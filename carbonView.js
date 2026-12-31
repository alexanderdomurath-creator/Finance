// carbonView.js – Tab „CO₂e“: CO₂-Cockpit (Sektor, Kostenträger, Status, Quelle, Verlauf), Rechner & Ledger
import { confirmDialog } from './confirmDialog.js?v=20261231-011';
import { makePicker, closePicker } from './picker.js?v=20261231-011';
import { carbonCardMixins, SOURCE_BADGES } from './carbonCards.js?v=20261231-011';
import { CarbonTimelineModal } from './carbonTimelineModal.js?v=20261231-011';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const numFmt = (n, d = 1) => Number(n || 0).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const fmtCo2 = kg => Math.abs(Number(kg || 0)) >= 1000 ? `${numFmt(Number(kg) / 1000, 2)} t` : `${numFmt(kg, 1)} kg`;

const CARD = 'bg-zinc-900 border border-zinc-800 rounded-xl p-4';
const TILE = 'bg-zinc-950 border border-zinc-800 rounded-lg p-3';
const INPUT = 'bg-zinc-950 border border-zinc-800 rounded px-3 py-2 text-sm text-white w-full';
const BTN = 'stash-brand-grad font-semibold rounded-xl px-3 py-2 text-sm transition hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed';
const SEG_ON = 'stash-brand-grad font-semibold';
const SEG_OFF = 'text-zinc-400 hover:text-white';

const KINDS = [['month', 'Monat'], ['quarter', 'Quartal'], ['year', 'Jahr'], ['last12', '12 Monate'], ['all', 'Gesamt']];
const nowMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

const TARIFF_STORAGE_KEY = 'stash_carbon_tariffs_v1';
const COLLAPSED_STORAGE_KEY = 'stash_carbon_collapsed_v1';

const readTariffs = () => {
  try {
    const raw = localStorage.getItem(TARIFF_STORAGE_KEY);
    return raw ? { ...window.FinCarbon.DEFAULT_TARIFFS, ...JSON.parse(raw) } : { ...window.FinCarbon.DEFAULT_TARIFFS };
  } catch {
    return { ...(window.FinCarbon?.DEFAULT_TARIFFS || { gasCtPerKwh: 11, electricityCtPerKwh: 32, carRentalEstimatedKm: 250 }) };
  }
};

const MODES = {
  flight: 'Flug (IATA)',
  mobility: 'Auto & Bahn',
  housing: 'Strom & Heizung',
  manual: 'Manuell / Gutschrift'
};

const ACTIVITY_OPTIONS = {
  mobility: [
    { value: 'car_petrol|liter', label: 'Benzin (Liter · 2,37 kg/l)' },
    { value: 'car_petrol|km', label: 'Pkw Benzin (km · 0,166 kg/km)' },
    { value: 'car_diesel|liter', label: 'Diesel (Liter · 2,65 kg/l)' },
    { value: 'car_diesel|km', label: 'Pkw Diesel (km · 0,160 kg/km)' },
    { value: 'train_ice|km', label: 'Bahn Fernverkehr ICE (km)' },
    { value: 'train_regional|km', label: 'Bahn Nahverkehr (km)' }
  ],
  housing: [
    { value: 'electricity_mix|kwh', label: 'Strommix (kWh)' },
    { value: 'heating_gas|kwh', label: 'Erdgas Heizung (kWh)' }
  ]
};

export class CarbonController {
  constructor(supabase, onNotify = null) {
    this.sb = supabase;
    this.onNotify = onNotify || (m => console.log(m));
    this.entries = [];
    this.factors = [];
    this.costObjects = [];
    this.financeDocs = [];
    this.available = true;
    this.error = null;
    this.loadedAt = null;

    // Cockpit-Zeitraum & Filter
    this.kind = 'year';
    this.anchor = nowMonth();
    this.chartMode = 'sector'; // 'sector' | 'status'
    this.excludeFlights = false;
    this.filterStatus = 'all'; // 'all' | 'verified' | 'estimated'
    this.filterSector = 'all'; // 'all' | 'mobility' | 'housing' | 'nutrition' | 'consumption'
    this.filterSource = 'all'; // 'all' | 'amber_inventory' | 'finance_import' | 'manual_travel' | 'reconciliation'
    this.filterCostObject = 'all';
    this.filterActivity = 'all';
    this.filterScope = 'all'; // 'all' | 'waste' | 'avoidable_loss'
    this.filterFraction = 'all'; // 'all' | 'residual' | 'organic' | 'recycling' | 'bulky'
    this.searchQuery = '';
    this.journalLimit = 100;

    // Rechner- & Journal-Detail/Edit-State
    this.mode = 'flight';
    this.reconcileId = null;
    this.detailId = null;
    this.editId = null;
    this.budgetInfoOpen = false;
    this.openKpiInfo = null;
    this.timelineModal = new CarbonTimelineModal({
      sb: supabase,
      onNotify: this.onNotify,
      onBooked: async () => {
        await this.load();
        this.render();
      }
    });
    document.addEventListener('click', (e) => {
      if (!this.container) return;
      if (this.budgetInfoOpen && !e.target.closest('#c-budget-info-wrap')) {
        this.budgetInfoOpen = false;
        this.container.querySelector('#c-budget-info-popover')?.classList.add('hidden');
        this.container.querySelector('#c-budget-info-btn')?.setAttribute('aria-expanded', 'false');
      }
      if (this.openKpiInfo && !e.target.closest('[data-c-kpi-info-wrap]')) {
        this.openKpiInfo = null;
        this.container.querySelectorAll('[data-c-kpi-info-pop]').forEach(p => p.classList.add('hidden'));
        this.container.querySelectorAll('[data-c-kpi-info-btn]').forEach(b => b.setAttribute('aria-expanded', 'false'));
      }
    });

    try { this.collapsed = new Set(JSON.parse(localStorage.getItem(COLLAPSED_STORAGE_KEY) || '[]')); }
    catch { this.collapsed = new Set(); }
  }

  async init(containerEl) {
    this.container = containerEl;
    this.budgetInfoOpen = false;
    this.openKpiInfo = null;
    containerEl.innerHTML = `<div class="text-sm text-zinc-400">Lade CO₂e-Daten…</div>`;
    await this.load();
    this.render();
  }

  async loadAllPaged(buildQuery) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await buildQuery().range(from, from + 999);
      if (error) return { data: out, error };
      out.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    return { data: out, error: null };
  }

  async load() {
    const [ledRes, facRes, coRes, docRes] = await Promise.all([
      this.loadAllPaged(() =>
        this.sb.from('carbon_ledger')
          .select('*')
          .order('booking_date', { ascending: false })
          .order('created_at', { ascending: false })
      ),
      this.sb.from('emission_factors').select('*').order('valid_from', { ascending: false }),
      this.sb.from('fin_cost_objects').select('*').order('code'),
      this.loadAllPaged(() =>
        this.sb.from('fin_documents')
          .select('id, posting_date, status, source, raw_hash, fin_document_items(account_id, amount, cost_object_id)')
          .neq('status', 'reversed')
          .order('posting_date', { ascending: false })
          .order('id')
      )
    ]);

    if (ledRes.error) {
      this.available = false;
      this.error = ledRes.error.message || String(ledRes.error);
      return;
    }
    this.available = true;
    this.entries = ledRes.data || [];
    this.factors = facRes.data || [];
    this.costObjects = coRes.data || [];
    this.financeDocs = window.FinPrivacy?.filterDocs ? window.FinPrivacy.filterDocs(docRes.data || []) : (docRes.data || []);
    this.loadedAt = new Date();
  }

  isOpen(key) {
    return !this.collapsed.has(key);
  }

  toggleSection(key, open) {
    if (open) this.collapsed.delete(key);
    else this.collapsed.add(key);
    try { localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify([...this.collapsed])); } catch {}
  }

  collapsibleCard(key, titleHtml, bodyHtml, { rightHtml = '', cardClass = CARD } = {}) {
    return `<details data-c-sec-key="${esc(key)}" ${this.isOpen(key) ? 'open' : ''} class="group/sec ${cardClass}">
      <summary class="relative list-none [&::-webkit-details-marker]:hidden cursor-pointer select-none flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <span class="text-zinc-500 group-open/sec:rotate-90 transition-transform inline-block text-sm leading-none">›</span>
          ${titleHtml}
        </div>
        ${rightHtml}
      </summary>
      <div class="mt-3">${bodyHtml}</div>
    </details>`;
  }

  setPeriod(kind) {
    this.kind = kind;
    const cur = nowMonth();
    if (kind === 'last12' || kind === 'all') this.anchor = cur;
    else if (this.anchor > cur) this.anchor = cur;
    this.render();
  }

  hasActiveFilters() {
    return this.filterStatus !== 'all'
      || this.filterSector !== 'all'
      || this.filterSource !== 'all'
      || this.filterCostObject !== 'all'
      || this.filterActivity !== 'all'
      || this.filterScope !== 'all'
      || this.filterFraction !== 'all'
      || Boolean(this.searchQuery.trim());
  }

  resetFilters() {
    this.filterStatus = 'all';
    this.filterSector = 'all';
    this.filterSource = 'all';
    this.filterCostObject = 'all';
    this.filterActivity = 'all';
    this.filterScope = 'all';
    this.filterFraction = 'all';
    this.searchQuery = '';
    this.render();
  }

  render() {
    const activeEl = document.activeElement;
    const keepSearchFocus = activeEl?.id === 'c-flt-search' ? { start: activeEl.selectionStart, end: activeEl.selectionEnd } : null;
    closePicker();
    if (!this.available) {
      this.container.innerHTML = `<div class="${CARD} text-sm text-amber-400">
        CO₂e-Ledger nicht verfügbar (${esc(this.error)}). Bitte zuerst <span class="font-mono">supabase/co2-carbon-ledger.sql</span> im Supabase SQL-Editor ausführen.
      </div>`;
      return;
    }

    const C = window.FinCarbon;
    const R = window.FinReport;
    const minDate = this.entries.length
      ? this.entries.reduce((m, e) => (e.booking_date < m ? e.booking_date : m), this.entries[0].booking_date)
      : null;
    const range = R.periodRange(this.kind, this.anchor, minDate);
    const canNav = ['month', 'quarter', 'year'].includes(this.kind);
    const atEnd = canNav && R.periodRange(this.kind, R.shiftAnchor(this.kind, this.anchor, 1)).fromMonth > nowMonth();

    const periodEntries = C.filterCarbonEntries(this.entries, { from: range.from, to: range.to });
    const filteredEntries = C.filterCarbonEntries(this.entries, {
      from: range.from,
      to: range.to,
      sector: this.filterSector,
      source: this.filterSource,
      costObjectId: this.filterCostObject,
      activityType: this.filterActivity,
      status: this.filterStatus,
      scope: this.filterScope,
      fraction: this.filterFraction,
      query: this.searchQuery,
      costObjects: this.costObjects
    });

    const sum = C.summarizeCarbon(filteredEntries, {
      costObjects: this.costObjects,
      financeDocs: this.financeDocs,
      periodStart: range.from,
      periodEnd: range.to
    });
    const wasteFinMap = C.buildWasteFinanceMap(this.financeDocs);
    const periodEstCount = periodEntries.filter(e => e.status === 'estimated').length;

    const seriesFrom = range.kind === 'all'
      ? R.addMonths(range.toMonth, -Math.min(35, Math.max(11, R.monthRange(range.fromMonth, range.toMonth).length - 1)))
      : range.kind === 'last12' ? range.fromMonth
      : range.kind === 'year' ? range.fromMonth
      : R.addMonths(range.toMonth, -11);

    const isFlight = e => /^flight_/i.test(String(e.activity_type || ''));
    const flightCount = filteredEntries.filter(isFlight).length;
    const chartEntries = this.excludeFlights ? filteredEntries.filter(e => !isFlight(e)) : filteredEntries;
    const series = C.monthlyCarbonSeries(chartEntries, seriesFrom, range.toMonth);
    const chartSum = this.excludeFlights
      ? C.summarizeCarbon(chartEntries, { costObjects: this.costObjects, periodStart: range.from, periodEnd: range.to })
      : sum;

    const verifiedCount = sum.byStatus.verified.count;
    const verifiedPct = sum.entryCount > 0 ? Math.round((verifiedCount / sum.entryCount) * 100) : 100;
    const rel = C.calcTargetRelation(sum.netKg, range);
    const chartRel = this.excludeFlights ? C.calcTargetRelation(chartSum.netKg, range) : rel;
    const deRefTons = rel.periodDeAvgKg / 1000;
    const targetRefTons = rel.periodTargetKg / 1000;
    const monthlyBudgetKg = Math.round((C.TARGET_15C_TONS * 1000) / 12);
    const deMonthlyKg = Math.round((C.DE_AVG_TONS * 1000) / 12);
    const pctDe = deRefTons > 0 ? Math.min(100, Math.round((sum.netTons / deRefTons) * 100)) : 0;

    const coById = new Map(this.costObjects.map(c => [c.id, c]));
    const today = new Date().toISOString().slice(0, 10);
    const activeCos = this.costObjects.filter(o => o.status !== 'CLOSED' && o.type !== 'PROFIT_CENTER');

    const airportList = Object.entries(C.AIRPORTS)
      .map(([code, [, , city]]) => `<option value="${code}">${code} – ${esc(city)}</option>`)
      .join('');

    this.container.innerHTML = `
      <div class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2.5">
          <div class="flex items-center gap-2">
            ${canNav ? `<button data-c-nav="-1" class="px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800" aria-label="Zurück">‹</button>` : ''}
            <h2 class="text-base font-medium text-zinc-100 min-w-[7.5rem] text-center">${esc(range.label)}</h2>
            ${canNav ? `<button data-c-nav="1" ${atEnd ? 'disabled' : ''} class="px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 disabled:opacity-30" aria-label="Weiter">›</button>` : ''}
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <div class="flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-xs">
              ${KINDS.map(([k, l]) => `<button data-c-kind="${k}" class="px-2.5 py-1 rounded ${this.kind === k ? SEG_ON : SEG_OFF}">${l}</button>`).join('')}
            </div>
          </div>
        </div>

        ${this.hasActiveFilters() ? this.renderActiveFilterBar(coById) : ''}

        ${periodEstCount > 0 && this.filterStatus !== 'estimated' ? `
          <button id="c-jump-est" class="w-full text-left bg-amber-500/10 border border-amber-500/30 text-amber-300 rounded-xl px-3.5 py-2 text-xs hover:bg-amber-500/15 flex items-center justify-between gap-2">
            <span><b>${periodEstCount} geschätzte Buchung${periodEstCount === 1 ? '' : 'en'}</b> (${esc(range.label)}) – Abschläge oder Mietwagen können mit Zählerstand/km abgeglichen werden.</span>
            <span class="underline shrink-0">Nur Schätzungen →</span>
          </button>` : ''}

        <!-- 1. KPI-Band (kompakt, p-3) -->
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div class="${TILE}">
            <div class="flex items-center justify-between gap-1.5">
              <div class="text-[11px] uppercase tracking-wider text-zinc-500 truncate">Brutto · ${esc(range.label)}</div>
              ${this.renderKpiInfo('gross', 'Brutto-Emissionen', `<p>Summe aller positiven CO₂e-Buchungen im gewählten Zeitraum (ohne Kompensationen und Einspeisungen).</p><p>Das Ziel (<span class="font-mono text-zinc-200">${numFmt(C.TARGET_15C_TONS, 1)} t/Jahr</span>) wird anteilig auf Monat oder Quartal skaliert.</p>`)}
            </div>
            <div class="text-lg font-mono font-semibold text-white mt-0.5 leading-tight">${fmtCo2(sum.grossKg)}</div>
            <div class="text-[11px] text-zinc-500 mt-0.5">${sum.entryCount} Buch. · Ziel ${numFmt(targetRefTons, 2)} t</div>
          </div>
          <div class="${TILE}">
            <div class="flex items-center justify-between gap-1.5">
              <div class="text-[11px] uppercase tracking-wider text-zinc-500 truncate">Netto · ${esc(range.label)}</div>
              ${this.renderKpiInfo('net', 'Netto-Emissionen', `<p>Brutto-Emissionen abzüglich Offsets und Einspeisungen (<span class="font-mono text-zinc-200">is_offset_or_feedin</span> bzw. negative Werte).</p><p>Der Balken zeigt den Anteil am deutschen Pro-Kopf-Durchschnitt (<span class="font-mono text-zinc-200">${numFmt(C.DE_AVG_TONS, 1)} t/Jahr</span>); grün bedeutet im 1,5°-Zielbereich.</p>`, 'right')}
            </div>
            <div class="text-lg font-mono font-semibold ${sum.netTons <= targetRefTons ? 'text-emerald-400' : 'text-amber-300'} mt-0.5 leading-tight">${fmtCo2(sum.netKg)}</div>
            <div class="w-full bg-zinc-800 h-1.5 rounded-full mt-1.5 overflow-hidden">
              <div class="h-full ${sum.netTons <= targetRefTons ? 'bg-emerald-500' : 'bg-amber-400'}" style="width:${pctDe}%"></div>
            </div>
            <div class="text-[11px] text-zinc-500 mt-1">${pctDe}% DE-Schnitt${sum.offsetKg > 0 ? ` (−${numFmt(sum.offsetKg, 1)} kg)` : ''}</div>
          </div>
          <div class="${TILE}">
            <div class="flex items-center justify-between gap-1.5">
              <div class="text-[11px] uppercase tracking-wider text-zinc-500 truncate">Datenqualität</div>
              ${this.renderKpiInfo('quality', 'Datenqualität (verified vs. estimated)', `<p><span class="text-emerald-300">verified</span>: Exakte Messwerte wie Tankbelege, Zählerstände oder Flugdistanzen.</p><p><span class="text-amber-300">estimated</span>: Schätzwerte wie Energieabschläge, Mietwagen-Schätzungen oder Abfall-Richtwerte. Schätzungen können im Journal abgeglichen werden.</p>`)}
            </div>
            <div class="text-lg font-mono font-semibold ${sum.estimatedCount ? 'text-amber-300' : 'text-emerald-400'} mt-0.5 leading-tight">${verifiedPct} % verifiziert</div>
            <div class="w-full bg-zinc-800 h-1.5 rounded-full mt-1.5 overflow-hidden flex">
              <div class="bg-emerald-500 h-full" style="width:${verifiedPct}%"></div>
              <div class="bg-amber-500 h-full" style="width:${100 - verifiedPct}%"></div>
            </div>
            <div class="text-[11px] text-zinc-500 mt-1">${verifiedCount} verified · ${sum.estimatedCount} estimated</div>
          </div>
          <div class="${TILE}">
            <div class="flex items-center justify-between gap-1.5">
              <div class="text-[11px] uppercase tracking-wider text-zinc-500 truncate">Intensität</div>
              ${this.renderKpiInfo('intensity', 'CO₂e-Intensität', `<p>Setzt deine Brutto-Emissionen ins Verhältnis zu deinen Finanzbuchungen im selben Zeitraum:</p><p><span class="font-mono text-zinc-200">kg/€</span> = Brutto-CO₂e geteilt durch Aufwandsbuchungen (Konten 4xxx–9xxx).</p><p><span class="font-mono text-zinc-200">kg / 1.000 € Eink.</span> = Brutto-CO₂e je 1.000 € Ertrag (Konten 3xxx).</p>`, 'right')}
            </div>
            <div class="text-lg font-mono font-semibold text-white mt-0.5 leading-tight">${sum.kgPerEur != null ? `${numFmt(sum.kgPerEur, 2)} kg/€` : '–'}</div>
            <div class="text-[11px] text-zinc-500 mt-0.5">${sum.kgPer1000Income != null ? `${numFmt(sum.kgPer1000Income, 1)} kg / 1.000 € Eink.` : 'Noch keine Einkünfte'}</div>
          </div>
        </div>

        <!-- 2. Analytics-Zentrum (8/4 Multi-Column auf Desktop) -->
        <div class="co2-analytics-grid">
          <div class="min-w-0">
            ${this.collapsibleCard(
              'sec:c-chart',
              `<h3 class="text-sm font-medium text-zinc-100">CO₂e-Verlauf je Monat${this.excludeFlights ? ' <span class="text-[11px] font-normal text-sky-300">· ohne Flüge</span>' : ''}</h3>`,
              this.renderChart(series, range, chartRel),
              {
                cardClass: 'bg-zinc-900 border border-zinc-800 rounded-xl p-3.5',
                rightHtml: `<div class="flex flex-wrap items-center gap-2 text-[11px]" onclick="event.stopPropagation()">
                  ${flightCount > 0 || this.excludeFlights ? `
                    <button type="button" id="c-toggle-noflights" title="Flugbuchungen im Diagramm ausblenden, um Alltags-Emissionen zu sehen" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border transition-colors ${this.excludeFlights ? 'bg-sky-500/20 text-sky-300 border-sky-500/50 font-medium' : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200 hover:border-zinc-700'}">
                      Ohne Flüge${flightCount > 0 ? ` <span class="opacity-70">(${flightCount})</span>` : ''}
                    </button>` : ''}
                  <div class="flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800">
                    <button type="button" data-c-chartmode="sector" class="px-2 py-0.5 rounded ${this.chartMode === 'sector' ? SEG_ON : SEG_OFF}">Sektoren</button>
                    <button type="button" data-c-chartmode="status" class="px-2 py-0.5 rounded ${this.chartMode === 'status' ? SEG_ON : SEG_OFF}">Status</button>
                  </div>
                  ${this.renderChartLegend(chartSum)}
                  <div id="c-budget-info-wrap" class="sm:relative flex items-center">
                    <button type="button" id="c-budget-info-btn" aria-label="Info zur 1,5°-Ziel-Linie" aria-expanded="${this.budgetInfoOpen ? 'true' : 'false'}" title="Was bedeutet die 1,5°-Markierung?" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border border-zinc-700 bg-zinc-950 hover:bg-zinc-800 text-emerald-400 hover:text-emerald-300 transition-colors">
                      <svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="10"/>
                        <line x1="12" y1="16" x2="12" y2="12"/>
                        <line x1="12" y1="8" x2="12.01" y2="8"/>
                      </svg>
                      <span>1,5°-Ziel</span>
                    </button>
                    <div id="c-budget-info-popover" role="dialog" aria-label="Erläuterung 1,5°-Ziel" class="${this.budgetInfoOpen ? '' : 'hidden '}absolute left-0 right-0 sm:left-auto sm:right-0 top-full mt-2 sm:w-80 z-40 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl p-3.5 text-xs text-zinc-300 space-y-2 cursor-default select-text">
                      <div class="flex items-center justify-between gap-2">
                        <span class="font-medium text-zinc-100">Was bedeutet das 1,5°-Ziel?</span>
                        <button type="button" id="c-budget-info-close" aria-label="Schließen" class="text-zinc-400 hover:text-white leading-none px-1">✕</button>
                      </div>
                      <p class="text-zinc-400 leading-relaxed">
                        Die gestrichelte grüne Linie markiert das persönliche Monatsbudget von <span class="font-mono text-emerald-400">~${monthlyBudgetKg} kg CO₂e/Monat</span> (<span class="font-mono text-zinc-200">${numFmt(C.TARGET_15C_TONS, 1)} t/Jahr</span>).
                      </p>
                      <ul class="space-y-1 text-zinc-400 list-disc pl-4 leading-relaxed">
                        <li><span class="text-zinc-200">Richtwert:</span> Entspricht dem global verträglichen Pro-Kopf-Budget pro Jahr, um die Erderwärmung auf 1,5 °C zu begrenzen.</li>
                        <li><span class="text-zinc-200">Einordnung:</span> Balken unter der Linie liegen im Zielbereich; der deutsche Durchschnitt liegt zum Vergleich bei <span class="font-mono text-zinc-200">${numFmt(C.DE_AVG_TONS, 1)} t/Jahr</span> (~${deMonthlyKg} kg/Monat).</li>
                        <li><span class="text-zinc-200">Einzelmonate:</span> Spitzen (z. B. Flüge oder Heizung) sind normal – entscheidend ist der Jahresschnitt.</li>
                      </ul>
                    </div>
                  </div>
                </div>`
              }
            )}
          </div>

          <div class="space-y-3 min-w-0">
            <div class="bg-zinc-900 border border-zinc-800 rounded-xl p-3 space-y-2">
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-1.5 min-w-0">
                  <div class="text-[11px] uppercase tracking-wider text-zinc-400 truncate">1,5°-Ziel pro Person</div>
                  ${this.renderKpiInfo('target_avg', 'Durchschnitt vs. 1,5°-Ziel', `<p>Normiert deinen Netto-Ausstoß auf Tage (bei Monatsansicht) bzw. Monate und vergleicht ihn direkt mit dem 1,5°-Pro-Kopf-Budget (<span class="font-mono text-zinc-200">${numFmt(C.TARGET_15C_TONS, 1)} t/Jahr</span>).</p><p>Zeigt zudem die Jahreshochrechnung auf Basis des aktuellen Zeitraums.</p>`, 'right')}
                </div>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-medium border shrink-0 ${
                  rel.onTrack
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : rel.pctOfTarget <= 150
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                      : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                }">
                  ${rel.onTrack ? 'Im Ziel' : `${numFmt(rel.pctOfTarget, 0)} %`}
                </span>
              </div>
              <div class="grid grid-cols-3 gap-2 pt-0.5">
                <div class="min-w-0">
                  <div class="text-[10px] text-zinc-500 truncate">${esc(rel.avgLabel)}</div>
                  <div class="text-sm font-mono font-semibold ${rel.onTrack ? 'text-emerald-400' : 'text-amber-300'} leading-tight mt-0.5">${fmtCo2(rel.avgKg)}</div>
                  <div class="text-[10px] text-zinc-500 truncate">/${esc(rel.unitLabel)}</div>
                </div>
                <div class="min-w-0">
                  <div class="text-[10px] text-zinc-500 truncate">Zielwert</div>
                  <div class="text-sm font-mono font-semibold text-zinc-100 leading-tight mt-0.5">${fmtCo2(rel.targetKg)}</div>
                  <div class="text-[10px] text-zinc-500 truncate">${numFmt(rel.annualTargetTons, 1)} t/J</div>
                </div>
                <div class="min-w-0">
                  <div class="text-[10px] text-zinc-500 truncate">Hochrechn.</div>
                  <div class="text-sm font-mono font-semibold ${rel.onTrack ? 'text-emerald-400' : rel.pctOfTarget <= 150 ? 'text-amber-300' : 'text-rose-400'} leading-tight mt-0.5">${numFmt(rel.annualizedTons, 2)} t</div>
                  <div class="text-[10px] text-zinc-500 truncate">${numFmt(rel.ratio, 2)}× Ziel</div>
                </div>
              </div>
              <div class="space-y-1 pt-0.5">
                <div class="relative w-full bg-zinc-800 h-1.5 rounded-full overflow-hidden">
                  <div class="h-full transition-all ${rel.onTrack ? 'bg-emerald-500' : rel.pctOfTarget <= 150 ? 'bg-amber-400' : 'bg-rose-500'}" style="width:${Math.max(0, Math.min(100, rel.pctOfTarget))}%"></div>
                </div>
                <div class="flex justify-between text-[10px] text-zinc-500 font-mono">
                  <span>${rel.deltaKg <= 0 ? `${fmtCo2(Math.abs(rel.deltaKg))} darunter` : `+${fmtCo2(rel.deltaKg)} darüber`}</span>
                  <span>${rel.isDailyPrimary ? `${rel.days} T.` : `${rel.months} Mon.`}</span>
                </div>
              </div>
            </div>

            <div class="co2-mini-grid">
              <div role="button" tabindex="0" data-c-pick-scope="waste" class="bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 cursor-pointer transition-colors ${this.filterScope === 'waste' ? 'ring-1 ring-emerald-500/60 bg-zinc-800/60' : 'hover:border-zinc-700'}">
                <div class="flex items-center justify-between gap-1">
                  <div class="text-[10px] uppercase tracking-wider text-zinc-500 truncate">Entsorgung 3.5</div>
                  ${this.renderKpiInfo('waste', 'Entsorgung (Scope 3.5)', `<p>Alle Abfall- und Entsorgungsbuchungen aus Amber (<span class="font-mono text-zinc-200">waste_scope_3_5</span> bzw. <span class="font-mono text-zinc-200">waste_*</span>).</p><p>Richtwerte je kg: Restmüll <span class="font-mono">0,35</span>, Biomüll/Verderb <span class="font-mono">0,15</span>, Wertstoff <span class="font-mono">0,03</span>, Sperrmüll <span class="font-mono">0,50 kg CO₂e</span>. Klick filtert das Journal.</p>`, 'right')}
                </div>
                <div class="text-sm font-mono font-semibold text-white mt-0.5 leading-tight">${fmtCo2(sum.waste.wasteCo2eKg)}</div>
                <div class="text-[10px] text-zinc-500 mt-0.5 truncate">${numFmt(sum.waste.wasteMassKg, 1)} kg · ${sum.waste.wasteCount} Buch.</div>
                ${Object.values(sum.waste.byFraction).filter(f => f.count > 0 || this.filterFraction === f.fraction).length ? `
                  <div class="flex flex-wrap gap-1 mt-1.5">
                    ${Object.values(sum.waste.byFraction).filter(f => f.count > 0 || this.filterFraction === f.fraction).map(f => `
                      <button type="button" data-c-pick-fraction="${esc(f.fraction)}" class="px-1.5 py-0.5 rounded text-[9px] leading-none border transition ${this.filterFraction === f.fraction ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:border-zinc-600'}">
                        ${esc(f.label)} ${numFmt(f.massKg, 1)} kg
                      </button>
                    `).join('')}
                  </div>` : ''}
              </div>
              <div role="button" tabindex="0" data-c-pick-scope="avoidable_loss" class="bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 cursor-pointer transition-colors ${this.filterScope === 'avoidable_loss' ? 'ring-1 ring-amber-500/60 bg-zinc-800/60' : 'hover:border-zinc-700'}">
                <div class="flex items-center justify-between gap-1">
                  <div class="text-[10px] uppercase tracking-wider text-zinc-500 truncate">Verluste (4900)</div>
                  ${this.renderKpiInfo('avoidable_loss', 'Vermeidbare Verluste (Kto 4900)', `<p>Verdorbene Lebensmittel und Inventurdifferenzen (Bewegungsart <span class="font-mono text-zinc-200">551</span> / <span class="font-mono text-zinc-200">organic</span> / <span class="font-mono text-zinc-200">4900</span>).</p><p>Der €-Wert stammt direkt aus den Soll-Buchungen auf Konto <span class="font-mono text-zinc-200">4900</span>; das CO₂e kombiniert Entsorgungs-CO₂e und ursprüngliches Einkaufs-CO₂e aus der Notiz.</p>`, 'right')}
                </div>
                <div class="text-sm font-mono font-semibold text-amber-300 mt-0.5 leading-tight">${eur(sum.waste.avoidableLoss.eur)}</div>
                <div class="text-[10px] text-zinc-400 mt-0.5 truncate">${fmtCo2(sum.waste.avoidableLoss.totalCo2eKg)} CO₂e</div>
                <div class="text-[10px] text-zinc-500 truncate">${sum.waste.avoidableLoss.finDocCount} Beleg${sum.waste.avoidableLoss.finDocCount === 1 ? '' : 'e'} · ${numFmt(sum.waste.avoidableLoss.massKg, 1)} kg</div>
              </div>
            </div>
          </div>
        </div>

        <!-- 3. Cross-Filter Breakdown-Grid (4 nebeneinander auf Desktop) -->
        <div class="co2-breakdown-grid">
          ${this.collapsibleCard('sec:c-sector', `<h3 class="text-xs font-semibold uppercase tracking-wider text-zinc-300">Nach Sektor</h3>`, this.renderSectorCard(sum), { cardClass: 'bg-zinc-900 border border-zinc-800 rounded-xl p-3' })}
          ${this.collapsibleCard('sec:c-source', `<h3 class="text-xs font-semibold uppercase tracking-wider text-zinc-300">Datenquelle &amp; Status</h3>`, this.renderSourceCard(sum), { cardClass: 'bg-zinc-900 border border-zinc-800 rounded-xl p-3' })}
          ${this.collapsibleCard('sec:c-co', `<h3 class="text-xs font-semibold uppercase tracking-wider text-zinc-300">Kostenträger (CO-PA)</h3>`, this.renderCostObjectCard(sum), { cardClass: 'bg-zinc-900 border border-zinc-800 rounded-xl p-3' })}
          ${this.collapsibleCard('sec:c-act', `<h3 class="text-xs font-semibold uppercase tracking-wider text-zinc-300">Top-Aktivitäten</h3>`, this.renderActivityCard(sum), { cardClass: 'bg-zinc-900 border border-zinc-800 rounded-xl p-3' })}
        </div>

        ${this.collapsibleCard(
          'sec:c-entry',
          '<h3 class="font-medium text-zinc-100">CO₂e-Buchung erfassen</h3>',
          `
            <div class="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
              <label class="text-xs text-zinc-400 sm:col-span-2">Datum
                <input id="c-date" type="date" class="${INPUT} mt-1" value="${today}">
              </label>
              <label class="text-xs text-zinc-400 sm:col-span-2">Kontierungsobjekt (KST / IA)
                <span id="c-co-slot"></span>
              </label>
              <label class="text-xs text-zinc-400 sm:col-span-2">Status
                <span id="c-status-slot"></span>
              </label>
              ${this.renderModeFields()}
              <input id="c-notes" class="${INPUT} col-span-2 sm:col-span-6" placeholder="Notiz (optional, z. B. Flugnummer, Zählerstand, Reise)">
            </div>
            <div class="mt-3 flex flex-wrap items-center justify-between gap-3">
              <div id="c-preview" class="text-xs text-zinc-400"></div>
              <button id="c-save" class="${BTN}" ${activeCos.length ? '' : 'disabled'}>CO₂e-Buchung speichern</button>
            </div>
          `,
          {
            rightHtml: `<div class="flex flex-wrap gap-1.5" onclick="event.stopPropagation()">
              ${Object.entries(MODES).map(([k, label]) => `
                <button type="button" data-c-mode="${k}" class="px-2.5 py-1 rounded-lg text-xs border transition ${this.mode === k ? 'stash-brand-grad font-semibold border-transparent' : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:bg-zinc-800'}">${label}</button>
              `).join('')}
            </div>`
          }
        )}

        <datalist id="iata-airports">${airportList}</datalist>

        ${this.collapsibleCard(
          'sec:c-journal',
          `<h3 class="font-medium text-zinc-100">CO₂e-Journal (${filteredEntries.length})</h3>`,
          this.renderJournalBody(filteredEntries, periodEstCount, coById, range, sum, wasteFinMap),
          {
            rightHtml: `<div class="flex flex-wrap items-center gap-2" onclick="event.stopPropagation()">
              <button type="button" id="c-timeline-import" class="px-2.5 py-1 rounded text-xs bg-emerald-950/60 hover:bg-emerald-900/70 text-emerald-300 border border-emerald-800/70">Timeline-Import (JSON)</button>
              <button type="button" id="c-backfill" class="px-2.5 py-1 rounded text-xs bg-zinc-800 hover:bg-zinc-700 text-sky-300 border border-zinc-700">Bankumsätze nachbuchen</button>
              <button type="button" id="c-csv-export" class="px-2.5 py-1 rounded text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700">CSV-Export</button>
              <button type="button" id="c-json-export" class="px-2.5 py-1 rounded text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700">JSON-Export</button>
              <button type="button" id="c-reload" class="px-2.5 py-1 rounded text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700">Neu laden</button>
            </div>`
          }
        )}
      </div>
      ${this.renderEditModal(coById)}
      <div id="c-chart-tip" class="pointer-events-none fixed z-50 hidden px-2.5 py-1.5 rounded-lg bg-zinc-950/95 border border-zinc-700 shadow-xl text-xs text-zinc-100 whitespace-nowrap"></div>
    `;

    this.bind(filteredEntries, range);
    this.updatePreview();
    if (keepSearchFocus) {
      const inp = this.container.querySelector('#c-flt-search');
      if (inp) {
        inp.focus();
        if (keepSearchFocus.start != null) inp.setSelectionRange(keepSearchFocus.start, keepSearchFocus.end);
      }
    }
  }

  renderKpiInfo(key, title, bodyHtml, align = 'left') {
    const open = this.openKpiInfo === key;
    const posCls = align === 'right' ? 'right-0' : 'left-0';
    return `<div data-c-kpi-info-wrap class="relative inline-flex items-center">
      <button type="button" data-c-kpi-info-btn="${esc(key)}" aria-label="Info: ${esc(title)}" aria-expanded="${open ? 'true' : 'false'}" title="Details zu dieser KPI" class="inline-flex items-center justify-center p-0.5 rounded text-zinc-500 hover:text-zinc-300 transition-colors shrink-0">
        <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>
        </svg>
      </button>
      <div data-c-kpi-info-pop="${esc(key)}" role="dialog" aria-label="${esc(title)}" style="width:min(20rem,calc(100vw - 2rem))" class="${open ? '' : 'hidden '}absolute ${posCls} top-full mt-2 z-50 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl p-3.5 text-xs text-zinc-300 space-y-1.5 cursor-default select-text font-sans normal-case tracking-normal text-left">
        <div class="flex items-center justify-between gap-2">
          <span class="font-medium text-zinc-100">${esc(title)}</span>
          <button type="button" data-c-kpi-info-close aria-label="Schließen" class="text-zinc-400 hover:text-white leading-none px-1">✕</button>
        </div>
        <div class="text-zinc-400 leading-relaxed space-y-1">${bodyHtml}</div>
      </div>
    </div>`;
  }

  renderActiveFilterBar(coById) {
    const C = window.FinCarbon;
    const pills = [];
    if (this.filterSector !== 'all') pills.push(`Sektor: ${C.SECTORS[this.filterSector] || this.filterSector}`);
    if (this.filterActivity !== 'all') pills.push(`Aktivität: ${C.activityLabel(this.filterActivity)}`);
    if (this.filterSource !== 'all') pills.push(`Quelle: ${C.sourceLabel(this.filterSource)}`);
    if (this.filterStatus !== 'all') pills.push(`Status: ${this.filterStatus}`);
    if (this.filterCostObject !== 'all') {
      const co = coById.get(this.filterCostObject);
      pills.push(`Objekt: ${co ? co.code : this.filterCostObject}`);
    }
    if (this.filterScope === 'waste') pills.push('Bereich: Entsorgung (Scope 3.5)');
    if (this.filterScope === 'avoidable_loss') pills.push('Bereich: Vermeidbare Verluste (4900)');
    if (this.filterFraction !== 'all') pills.push(`Fraktion: ${C.WASTE_FRACTIONS[this.filterFraction] || this.filterFraction}`);
    if (this.searchQuery.trim()) pills.push(`Suche: „${this.searchQuery.trim()}“`);
    return `
      <div class="flex flex-wrap items-center justify-between gap-2 bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-3 py-2 text-xs text-emerald-200">
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="text-emerald-400 font-medium">Aktive Filter:</span>
          ${pills.map(p => `<span class="px-2 py-0.5 rounded bg-zinc-900/90 border border-emerald-500/30">${esc(p)}</span>`).join('')}
        </div>
        <button type="button" id="c-reset-filters" class="underline text-emerald-300 hover:text-white">Filter zurücksetzen</button>
      </div>`;
  }

  renderJournalBody(visibleEntries, periodEstCount, coById, range, sum, wasteFinMap = new Map()) {
    const C = window.FinCarbon;
    const activeCoList = this.costObjects.filter(o => o.type !== 'PROFIT_CENTER');
    const shown = visibleEntries.slice(0, this.journalLimit);

    const actSet = new Set(Object.keys(C.ACTIVITY_LABELS));
    for (const f of this.factors) if (f.category) actSet.add(f.category);
    for (const e of this.entries) if (e.activity_type) actSet.add(e.activity_type);
    const actOpts = [...actSet].sort((a, b) => C.activityLabel(a).localeCompare(C.activityLabel(b), 'de'));

    const srcSet = new Set(Object.keys(C.SOURCE_LABELS));
    for (const e of this.entries) if (e.source_system) srcSet.add(e.source_system);
    const srcOpts = [...srcSet];

    const verifiedCount = sum ? sum.byStatus.verified.count : visibleEntries.filter(e => e.status !== 'estimated').length;
    const estCount = sum ? sum.estimatedCount : visibleEntries.filter(e => e.status === 'estimated').length;
    const verifiedPct = visibleEntries.length > 0 ? Math.round((verifiedCount / visibleEntries.length) * 100) : 100;
    const netKg = sum ? sum.netKg : visibleEntries.reduce((a, e) => a + Number(e.co2e_kg || 0), 0);
    const offsetKg = sum ? sum.offsetKg : visibleEntries.reduce((a, e) => a + ((e.is_offset_or_feedin || Number(e.co2e_kg) < 0) ? Math.abs(Number(e.co2e_kg || 0)) : 0), 0);

    return `
      <div class="space-y-2 mb-3 text-xs">
        <div class="relative flex items-center gap-2">
          <input id="c-flt-search" type="search" class="${INPUT} py-1.5 text-xs pr-8" placeholder="Suche in Notiz, Referenz (source_ref_id), Aktivität, Kostenträger…" value="${esc(this.searchQuery)}">
          ${this.searchQuery ? `<button type="button" id="c-flt-search-clear" title="Suche leeren" class="px-2 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700 shrink-0">✕</button>` : ''}
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <div class="flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800">
            <button type="button" data-c-flt-scope="all" class="px-2.5 py-1 rounded ${this.filterScope === 'all' ? SEG_ON : SEG_OFF}">Alle</button>
            <button type="button" data-c-flt-scope="waste" class="px-2.5 py-1 rounded ${this.filterScope === 'waste' ? SEG_ON : SEG_OFF}">Entsorgung (Scope 3.5)</button>
            <button type="button" data-c-flt-scope="avoidable_loss" class="px-2.5 py-1 rounded ${this.filterScope === 'avoidable_loss' ? SEG_ON : SEG_OFF}">Vermeidbare Verluste (4900)</button>
          </div>
          <select id="c-flt-fraction" class="${INPUT} py-1 text-xs w-auto min-w-[11rem]">
            <option value="all" ${this.filterFraction === 'all' ? 'selected' : ''}>Alle Fraktionen</option>
            ${Object.entries(C.WASTE_FRACTIONS).map(([k, v]) => `<option value="${k}" ${this.filterFraction === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}
          </select>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <select id="c-flt-sector" class="${INPUT} py-1.5 text-xs">
            <option value="all">Alle Sektoren</option>
            ${Object.entries(C.SECTORS).map(([k, v]) => `<option value="${k}" ${this.filterSector === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}
          </select>
          <select id="c-flt-act" class="${INPUT} py-1.5 text-xs">
            <option value="all">Alle Aktivitäten</option>
            ${actOpts.map(k => `<option value="${esc(k)}" ${this.filterActivity === k ? 'selected' : ''}>${esc(C.activityLabel(k))}</option>`).join('')}
          </select>
          <select id="c-flt-co" class="${INPUT} py-1.5 text-xs">
            <option value="all">Alle Kostenträger</option>
            ${activeCoList.map(o => `<option value="${esc(o.id)}" ${this.filterCostObject === o.id ? 'selected' : ''}>${esc(o.code)} · ${esc(o.name)}</option>`).join('')}
          </select>
          <select id="c-flt-source" class="${INPUT} py-1.5 text-xs">
            <option value="all">Alle Quellen</option>
            ${srcOpts.map(k => `<option value="${esc(k)}" ${this.filterSource === k ? 'selected' : ''}>${esc(C.sourceLabel(k))}</option>`).join('')}
          </select>
          <select id="c-flt-status" class="${INPUT} py-1.5 text-xs">
            <option value="all" ${this.filterStatus === 'all' ? 'selected' : ''}>Alle Status</option>
            <option value="verified" ${this.filterStatus === 'verified' ? 'selected' : ''}>Nur verified</option>
            <option value="estimated" ${this.filterStatus === 'estimated' ? 'selected' : ''}>Nur estimated (${periodEstCount})</option>
          </select>
        </div>
      </div>
      <div class="mb-3 px-3 py-2 rounded-lg bg-zinc-950/80 border border-zinc-800/90 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex flex-wrap items-center gap-3">
          <span class="text-zinc-400">Gefiltert: <strong class="font-mono text-zinc-100">${visibleEntries.length}</strong> Buchung${visibleEntries.length === 1 ? '' : 'en'}</span>
          <span class="text-zinc-400">Netto: <strong class="font-mono ${netKg < 0 ? 'text-emerald-400' : 'text-white'}">${fmtCo2(netKg)}</strong>${offsetKg > 0 ? ` <span class="text-emerald-400/90">(−${numFmt(offsetKg, 1)} kg Offset)</span>` : ''}</span>
        </div>
        <div class="text-zinc-400">
          <span class="${estCount ? 'text-amber-300' : 'text-emerald-400'} font-mono">${verifiedPct} %</span> verified
          <span class="text-zinc-500">(${verifiedCount} ver. · ${estCount} est.)</span>
        </div>
      </div>
      ${this.renderTariffSettings()}
      ${this.filterStatus === 'estimated' && periodEstCount > 0 ? this.renderAnnualReconciliation() : ''}
      ${shown.length ? `
        <div class="divide-y divide-zinc-800/80 text-sm">
          ${shown.map(e => {
            const co = coById.get(e.cost_object_id);
            const isEst = e.status === 'estimated';
            const isOff = e.is_offset_or_feedin || Number(e.co2e_kg) < 0;
            const showRec = this.reconcileId === e.id;
            const showDet = this.detailId === e.id;
            const badge = SOURCE_BADGES[e.source_system] || { short: e.source_system || '–', cls: 'bg-zinc-800 text-zinc-300 border-zinc-700' };
            const wasteFrac = C.isWasteEntry(e) ? C.getWasteFraction(e) : null;
            const wasteLogId = C.extractWasteLogId(e);
            const finMatch = wasteLogId ? wasteFinMap.get(wasteLogId) : null;
            const descTitle = `${C.activityLabel(e.activity_type)} · ${numFmt(e.quantity, 2)} ${e.unit}${e.notes ? ` · ${e.notes}` : ''}`;
            return `
              <div class="py-2.5">
                <div class="co2-journal-row">
                  <div class="co2-journal-main">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="font-mono text-xs text-zinc-400">${esc(e.booking_date)}</span>
                      <span class="font-mono text-xs text-white" title="${esc(co?.name || '')}">${esc(co?.code || '–')}</span>
                      <span class="px-1.5 py-0.5 rounded text-[10px] border ${badge.cls}" title="${esc(e.source_ref_id || '')}">${esc(badge.short)}</span>
                      <span class="px-1.5 py-0.5 rounded text-[10px] border ${isEst ? 'bg-amber-500/15 text-amber-300 border-amber-500/30' : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'}">${isEst ? 'estimated' : 'verified'}</span>
                      ${isOff ? `<span class="px-1.5 py-0.5 rounded text-[10px] border bg-emerald-500/10 text-emerald-300 border-emerald-500/30">Offset</span>` : ''}
                      ${wasteFrac ? `<span class="px-1.5 py-0.5 rounded text-[10px] border bg-zinc-800 text-zinc-200 border-zinc-700">${esc(C.WASTE_FRACTIONS[wasteFrac] || wasteFrac)}</span>` : ''}
                      ${finMatch && finMatch.eur4900 > 0 ? `<span class="px-1.5 py-0.5 rounded text-[10px] border bg-amber-500/15 text-amber-300 border-amber-500/30 font-mono">Kto 4900: ${eur(finMatch.eur4900)}</span>` : ''}
                      <span class="text-xs text-zinc-400">${esc(C.SECTORS[e.sector] || e.sector)}</span>
                    </div>
                    <div class="text-xs text-zinc-300 mt-0.5 co2-journal-desc" title="${esc(descTitle)}">
                      <span>${esc(C.activityLabel(e.activity_type))}</span> · <span class="font-mono">${numFmt(e.quantity, 2)} ${esc(e.unit)}</span>
                      ${e.notes ? `<span class="text-zinc-500"> · ${esc(e.notes)}</span>` : ''}
                    </div>
                  </div>
                  <div class="co2-journal-actions">
                    <span class="font-mono text-sm font-medium mr-1 whitespace-nowrap ${isOff ? 'text-emerald-400' : 'text-zinc-100'}">${numFmt(e.co2e_kg, 2)} kg</span>
                    <button type="button" data-c-detail="${esc(e.id)}" class="text-xs px-2 py-1 rounded-lg border transition ${showDet ? 'stash-brand-grad font-semibold border-transparent' : 'border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-300'}">Details</button>
                    <button type="button" data-c-edit="${esc(e.id)}" class="text-xs px-2 py-1 rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-200">Bearbeiten</button>
                    ${!isOff ? `<button type="button" data-c-reverse="${esc(e.id)}" class="text-xs px-2 py-1 rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-amber-300">Storno</button>` : ''}
                    <button type="button" data-c-del="${esc(e.id)}" class="text-xs px-2 py-1 rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-red-300">Löschen</button>
                  </div>
                </div>
                ${showDet ? this.renderEntryDetail(e, co, finMatch, showRec) : ''}
              </div>`;
          }).join('')}
        </div>
        ${visibleEntries.length > shown.length ? `
          <div class="mt-3 text-center">
            <button type="button" id="c-show-more" class="text-xs px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700">
              Weitere anzeigen (${shown.length} von ${visibleEntries.length})
            </button>
          </div>` : ''}`
      : `<p class="text-xs text-zinc-500">Keine Einträge für ${esc(range.label)} mit diesen Filtern.</p>`}
      <p class="text-[11px] text-zinc-500 mt-3">${this.entries.length} Buchungen gesamt geladen${this.loadedAt ? ` · Stand ${this.loadedAt.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr` : ''}</p>
    `;
  }

  renderEntryDetail(e, co, finMatch = null, showRec = false) {
    const C = window.FinCarbon;
    const isEst = e.status === 'estimated';
    const isOff = e.is_offset_or_feedin || Number(e.co2e_kg) < 0;
    const refInfo = C.describeCarbonSourceRef(e.source_system, e.source_ref_id);
    const factor = C.resolveFactor(this.factors, e.activity_type, e.unit, e.booking_date);
    const factorRow = this.factors.find(f =>
      f.category === e.activity_type && f.unit === e.unit
      && (!f.valid_from || f.valid_from <= e.booking_date)
      && (!f.valid_to || f.valid_to >= e.booking_date)
    );
    const createdStr = e.created_at ? new Date(e.created_at).toLocaleString('de-DE') : '–';
    const purchaseKg = C.parsePurchaseCo2eFromNotes(e.notes);
    return `
      <div class="mt-2 p-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs space-y-2">
        ${e.source_system === 'amber_inventory' ? `
          <div class="px-2.5 py-1.5 rounded border border-amber-500/30 bg-amber-500/10 text-amber-200">
            <strong>Ember / Amber Buchung:</strong> Automatisch aus Ember synchronisiert. Änderungen oder Löschungen in Stash werden nicht an Ember zurückgemeldet; zum Neutralisieren ohne erneuten Import empfiehlt sich „Storno“.
          </div>` : ''}
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-zinc-300">
          <div><span class="text-zinc-500">Kostenträger:</span> <span class="font-mono text-white">${esc(co?.code || '–')}</span> ${co?.name ? `· ${esc(co.name)}` : ''}</div>
          <div><span class="text-zinc-500">Aktivität (Key):</span> <span class="font-mono">${esc(e.activity_type)}</span> (${esc(e.unit)})</div>
          <div><span class="text-zinc-500">Emissionsfaktor:</span> ${factor != null ? `<span class="font-mono">${numFmt(factor, 4)} kg/${esc(e.unit)}</span>${factorRow?.source_note ? ` <span class="text-zinc-500">(${esc(factorRow.source_note)})</span>` : ''}` : 'Manuell / kein Faktor'}</div>
          <div><span class="text-zinc-500">Quellsystem:</span> ${esc(C.sourceLabel(e.source_system))} <span class="font-mono text-zinc-500">(${esc(e.source_system)})</span></div>
          <div><span class="text-zinc-500">Referenz-ID:</span> <span class="font-mono break-all">${esc(e.source_ref_id || '–')}</span>${refInfo ? ` <span class="text-zinc-400">(${esc(refInfo.kind)})</span>` : ''}</div>
          <div><span class="text-zinc-500">Offset / Einspeisung:</span> ${e.is_offset_or_feedin ? 'Ja' : 'Nein'} · <span class="text-zinc-500">Erstellt:</span> ${esc(createdStr)}</div>
          ${purchaseKg > 0 ? `<div><span class="text-zinc-500">Einkaufs-CO₂e (lt. Notiz):</span> <span class="font-mono text-amber-300">${numFmt(purchaseKg, 2)} kg</span></div>` : ''}
          ${finMatch ? `<div><span class="text-zinc-500">Finanzbeleg (Kto 4900):</span> <span class="font-mono text-amber-300">${eur(finMatch.eur4900)}</span> <span class="text-zinc-500">(${esc(finMatch.doc.posting_date)} · ${esc(finMatch.doc.raw_hash || '')})</span></div>` : ''}
        </div>
        ${e.notes ? `<div class="pt-1 border-t border-zinc-800/80 text-zinc-300"><span class="text-zinc-500">Notiz:</span> ${esc(e.notes)}</div>` : ''}
        ${!isOff ? `
          <div class="pt-2 border-t border-zinc-800/80 flex flex-wrap items-center justify-between gap-2">
            <span class="text-[11px] text-zinc-500">Menge &amp; aktuellen Emissionsfaktor abgleichen (setzt Status auf <span class="font-mono text-zinc-400">verified</span>).</span>
            <button type="button" data-c-reconcile="${esc(e.id)}" class="text-xs px-2.5 py-1 rounded border transition ${showRec ? 'bg-zinc-700 text-white border-zinc-600' : isEst ? 'border-amber-700 bg-amber-950/40 hover:bg-amber-900/50 text-amber-300' : 'border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-200'}">${showRec ? 'Abgleich schließen' : 'Abgleichen'}</button>
          </div>
          ${showRec ? `
            <div class="p-2.5 rounded-lg bg-zinc-900/80 border border-zinc-800 flex flex-wrap items-center gap-2 text-xs">
              <span class="text-zinc-400">Echte Menge (${esc(e.unit)}):</span>
              <input id="c-rec-qty" inputmode="decimal" class="bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-white w-28" value="${esc(e.quantity)}">
              <button type="button" data-c-rec-save="${esc(e.id)}" class="px-2.5 py-1 rounded-lg stash-brand-grad font-semibold transition hover:opacity-90">Übernehmen &amp; verifizieren</button>
              <button type="button" data-c-rec-cancel class="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Abbrechen</button>
            </div>` : ''}` : ''}
      </div>`;
  }

  renderEditModal(coById) {
    if (!this.editId) return '';
    const e = this.entries.find(x => x.id === this.editId);
    if (!e) return '';
    const C = window.FinCarbon;
    const actSet = new Set(Object.keys(C.ACTIVITY_LABELS));
    for (const f of this.factors) if (f.category) actSet.add(f.category);
    if (e.activity_type) actSet.add(e.activity_type);
    const actOpts = [...actSet].sort((a, b) => C.activityLabel(a).localeCompare(C.activityLabel(b), 'de'));
    const cos = this.costObjects.filter(o => o.type !== 'PROFIT_CENTER' && (o.status !== 'CLOSED' || o.id === e.cost_object_id));
    const units = ['km', 'liter', 'kwh', 'eur', 'kg'];
    const isCar = ['car', 'car_petrol', 'car_diesel'].includes(e.activity_type);
    const occ = window.FinTimelineCarbon?.parseOccupantsFromNotes?.(e.notes) || 1;
    return `
      <div id="c-edit-modal" class="fixed inset-0 z-[80] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3">
        <div class="bg-zinc-900 border border-zinc-800 rounded-xl w-full max-w-lg p-4 sm:p-5 text-zinc-100 shadow-2xl max-h-[90vh] overflow-y-auto">
          <div class="flex items-center justify-between gap-2 mb-3">
            <h3 class="text-base font-semibold text-white">CO₂e-Buchung bearbeiten</h3>
            <button type="button" id="c-ed-close" class="text-zinc-400 hover:text-white px-2 py-1 text-sm">✕</button>
          </div>
          ${e.source_system === 'amber_inventory' ? `
            <div class="mb-3 p-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-200">
              <strong>Hinweis (Ember/Amber):</strong> Diese Buchung stammt aus <span class="font-mono">${esc(e.source_system)}</span>${e.source_ref_id ? ` (<span class="font-mono">${esc(e.source_ref_id)}</span>)` : ''}. Änderungen wirken nur in Stash.
            </div>` : ''}
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <label class="text-zinc-400">Datum
              <input id="c-ed-date" type="date" class="${INPUT} mt-1" value="${esc(e.booking_date)}">
            </label>
            <label class="text-zinc-400">Sektor
              <select id="c-ed-sector" class="${INPUT} mt-1">
                ${Object.entries(C.SECTORS).map(([k, v]) => `<option value="${k}" ${e.sector === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}
              </select>
            </label>
            <label class="text-zinc-400 sm:col-span-2">Kostenträger
              <select id="c-ed-co" class="${INPUT} mt-1">
                ${cos.map(o => `<option value="${esc(o.id)}" ${e.cost_object_id === o.id ? 'selected' : ''}>${esc(o.code)} · ${esc(o.name)}</option>`).join('')}
              </select>
            </label>
            <label class="text-zinc-400 sm:col-span-2">Aktivität
              <select id="c-ed-act" class="${INPUT} mt-1">
                ${actOpts.map(k => `<option value="${esc(k)}" ${e.activity_type === k ? 'selected' : ''}>${esc(C.activityLabel(k))} (${esc(k)})</option>`).join('')}
              </select>
            </label>
            <div id="c-ed-occ-wrap" class="sm:col-span-2 ${isCar ? '' : 'hidden'}">
              <div class="text-zinc-400 mb-1">Personen-Teiler (PKW)</div>
              <div class="flex flex-wrap items-center gap-1.5">
                ${[1, 2, 3, 4].map(n => `
                  <button type="button" data-c-ed-occ="${n}" class="px-2.5 py-1 rounded text-xs border transition ${
                    occ === n
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/60 font-semibold'
                      : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                  }">${n}</button>
                `).join('')}
                <input id="c-ed-occ" type="number" min="1" max="99" step="1" value="${occ}" title="Anzahl Personen (>= 1)" class="w-16 bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-xs text-center text-white">
                <span class="text-zinc-500">Pers. (teilt CO₂e automatisch)</span>
              </div>
            </div>
            <label class="text-zinc-400">Menge
              <input id="c-ed-qty" inputmode="decimal" class="${INPUT} mt-1" value="${esc(e.quantity)}">
            </label>
            <label class="text-zinc-400">Einheit
              <select id="c-ed-unit" class="${INPUT} mt-1">
                ${units.map(u => `<option value="${u}" ${e.unit === u ? 'selected' : ''}>${u}</option>`).join('')}
              </select>
            </label>
            <label class="text-zinc-400">CO₂e (kg)
              <div class="flex gap-1.5 mt-1">
                <input id="c-ed-kg" inputmode="decimal" class="${INPUT}" value="${esc(e.co2e_kg)}">
                <button type="button" id="c-ed-recalc" title="CO₂e aus Emissionsfaktor neu berechnen" class="px-2.5 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 shrink-0">↻</button>
              </div>
            </label>
            <div class="text-zinc-400">Status
              <input id="c-ed-status" type="hidden" value="${e.status === 'estimated' ? 'estimated' : 'verified'}">
              <div class="mt-1 grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-zinc-950 border border-zinc-800" role="group" aria-label="Status">
                <button type="button" data-c-ed-status="estimated" aria-pressed="${e.status === 'estimated' ? 'true' : 'false'}" class="px-2 py-1.5 rounded text-xs font-medium transition ${e.status === 'estimated' ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40' : 'text-zinc-400 hover:text-zinc-200 border border-transparent'}">estimated</button>
                <button type="button" data-c-ed-status="verified" aria-pressed="${e.status !== 'estimated' ? 'true' : 'false'}" class="px-2 py-1.5 rounded text-xs font-medium transition ${e.status !== 'estimated' ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' : 'text-zinc-400 hover:text-zinc-200 border border-transparent'}">verified</button>
              </div>
            </div>
            <label class="flex items-center gap-2 text-zinc-300 sm:col-span-2 pt-1">
              <input id="c-ed-offset" type="checkbox" class="rounded bg-zinc-950 border-zinc-700" ${e.is_offset_or_feedin ? 'checked' : ''}> Gutschrift / Offset / Einspeisung
            </label>
            <label class="text-zinc-400 sm:col-span-2">Notiz
              <input id="c-ed-notes" class="${INPUT} mt-1" value="${esc(e.notes || '')}" placeholder="Optional">
            </label>
          </div>
          <div class="mt-4 flex justify-end gap-2">
            <button type="button" id="c-ed-cancel" class="px-3 py-2 rounded-lg text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Abbrechen</button>
            <button type="button" id="c-ed-save" class="${BTN} text-xs">Änderungen speichern</button>
          </div>
        </div>
      </div>`;
  }

  renderModeFields() {
    const C = window.FinCarbon;
    if (this.mode === 'flight') {
      return `
        <label class="text-xs text-zinc-400 sm:col-span-1">Start (IATA)
          <input id="c-from" list="iata-airports" class="${INPUT} mt-1 font-mono uppercase" placeholder="HAJ" maxlength="3">
        </label>
        <label class="text-xs text-zinc-400 sm:col-span-1">Ziel (IATA)
          <input id="c-to" list="iata-airports" class="${INPUT} mt-1 font-mono uppercase" placeholder="FUE" maxlength="3">
        </label>
        <label class="text-xs text-zinc-400 sm:col-span-2">Kabinenklasse
          <span id="c-cabin-slot"></span>
        </label>
        <label class="text-xs text-zinc-400 sm:col-span-1">Distanz km (Fallback)
          <input id="c-dist" inputmode="decimal" class="${INPUT} mt-1" placeholder="auto">
        </label>
        <label class="flex items-center gap-2 text-xs text-zinc-300 sm:col-span-1 pt-5">
          <input id="c-round" type="checkbox" class="rounded bg-zinc-950 border-zinc-700"> Hin &amp; Rück
        </label>`;
    }
    if (this.mode === 'mobility' || this.mode === 'housing') {
      return `
        <label class="text-xs text-zinc-400 sm:col-span-3">Aktivität &amp; Einheit
          <span id="c-act-slot"></span>
        </label>
        <label class="text-xs text-zinc-400 sm:col-span-3">Menge (km / Liter / kWh)
          <input id="c-qty" inputmode="decimal" class="${INPUT} mt-1" placeholder="z. B. 45">
        </label>`;
    }
    return `
      <label class="text-xs text-zinc-400 sm:col-span-2">Sektor
        <span id="c-sector-slot"></span>
      </label>
      <label class="text-xs text-zinc-400 sm:col-span-2">Aktivität / Bezeichnung
        <input id="c-manual-type" class="${INPUT} mt-1" placeholder="z. B. pv_feedin / atmosfair">
      </label>
      <label class="text-xs text-zinc-400 sm:col-span-1">CO₂e (kg)
        <input id="c-manual-kg" inputmode="decimal" class="${INPUT} mt-1" placeholder="z. B. 50">
      </label>
      <label class="flex items-center gap-2 text-xs text-zinc-300 sm:col-span-1 pt-5">
        <input id="c-offset" type="checkbox" class="rounded bg-zinc-950 border-zinc-700"> Gutschrift/Offset
      </label>`;
  }

  computeDraft() {
    const C = window.FinCarbon;
    const q = id => this.container.querySelector('#' + id);
    const booking_date = q('c-date')?.value;
    const cost_object_id = q('c-co')?.value;
    const status = q('c-status')?.value || 'verified';
    const notes = q('c-notes')?.value.trim() || null;

    if (this.mode === 'flight') {
      const fromCode = q('c-from')?.value.trim().toUpperCase();
      const toCode = q('c-to')?.value.trim().toUpperCase();
      const distVal = parseFloat(String(q('c-dist')?.value || '').replace(',', '.'));
      const cabinClass = q('c-cabin')?.value || 'economy';
      const roundTrip = Boolean(q('c-round')?.checked);
      const baseFactor = C.resolveFactor(this.factors, 'flight_base', 'km', booking_date) ?? C.FLIGHT_BASE_KG_PER_KM;
      const res = C.calcFlight({
        fromCode,
        toCode,
        distanceKm: Number.isFinite(distVal) && distVal > 0 ? distVal : null,
        cabinClass,
        roundTrip,
        baseFactor
      });
      const route = res.from && res.to ? `${res.from.code}–${res.to.code}` : `${res.greatCircleKm} km`;
      return {
        booking_date,
        sector: 'mobility',
        cost_object_id,
        activity_type: `flight_${cabinClass}`,
        quantity: res.totalKm,
        unit: 'km',
        co2e_kg: res.co2eKg,
        is_offset_or_feedin: false,
        status,
        source_system: 'manual_travel',
        notes: [route, roundTrip ? 'Hin+Rück' : 'One-Way', notes].filter(Boolean).join(' · '),
        preview: `Großkreis ${numFmt(res.greatCircleKm, 0)} km + ${res.detourKm} km Umweg = ${numFmt(res.totalKm, 0)} km · RFI ${res.rfi} × ${res.cabinFactor} → <strong class="text-white">${numFmt(res.co2eKg, 1)} kg CO₂e</strong>`
      };
    }

    if (this.mode === 'mobility' || this.mode === 'housing') {
      const [category, unit] = String(q('c-act')?.value || '').split('|');
      const qty = parseFloat(String(q('c-qty')?.value || '').replace(',', '.'));
      const res = C.calcActivity({ category, unit, quantity: qty, date: booking_date, factors: this.factors });
      return {
        booking_date,
        sector: this.mode === 'housing' ? 'housing' : 'mobility',
        cost_object_id,
        activity_type: category,
        quantity: qty,
        unit,
        co2e_kg: res.co2eKg,
        is_offset_or_feedin: false,
        status,
        source_system: 'manual_travel',
        notes,
        preview: `Faktor ${numFmt(res.factor, 3)} kg/${unit} → <strong class="text-white">${numFmt(res.co2eKg, 2)} kg CO₂e</strong>`
      };
    }

    const sector = q('c-sector')?.value || 'consumption';
    const activity_type = q('c-manual-type')?.value.trim() || 'manual_entry';
    const kgRaw = parseFloat(String(q('c-manual-kg')?.value || '').replace(',', '.'));
    const isOffset = Boolean(q('c-offset')?.checked);
    if (!Number.isFinite(kgRaw) || kgRaw === 0) throw new Error('Bitte einen gültigen CO₂e-Wert in kg eingeben.');
    const co2e_kg = isOffset ? -Math.abs(kgRaw) : kgRaw;
    return {
      booking_date,
      sector,
      cost_object_id,
      activity_type,
      quantity: Math.abs(co2e_kg),
      unit: 'kg',
      co2e_kg,
      is_offset_or_feedin: isOffset || co2e_kg < 0,
      status,
      source_system: 'manual_travel',
      notes,
      preview: `Direktbuchung: <strong class="${co2e_kg < 0 ? 'text-emerald-400' : 'text-white'}">${numFmt(co2e_kg, 2)} kg CO₂e</strong>`
    };
  }

  updatePreview() {
    const el = this.container.querySelector('#c-preview');
    if (!el) return;
    try {
      const d = this.computeDraft();
      el.innerHTML = d.preview;
    } catch (e) {
      el.textContent = e.message || '';
    }
  }

  renderTariffSettings() {
    const t = readTariffs();
    return `
      <details class="mb-3 rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-xs">
        <summary class="cursor-pointer text-zinc-400 hover:text-zinc-200">Bank-Import-Tarife &amp; Schätzwerte (Gas ${numFmt(t.gasCtPerKwh, 1)} ct/kWh · Strom ${numFmt(t.electricityCtPerKwh, 1)} ct/kWh · Mietwagen ${t.carRentalEstimatedKm} km)</summary>
        <div class="grid grid-cols-1 sm:grid-cols-4 gap-2 mt-2.5 pt-2 border-t border-zinc-800/80">
          <label class="text-zinc-400">Gas Arbeitspreis (ct/kWh)
            <input id="c-tar-gas" inputmode="decimal" class="${INPUT} mt-1" value="${esc(t.gasCtPerKwh)}">
          </label>
          <label class="text-zinc-400">Strom Arbeitspreis (ct/kWh)
            <input id="c-tar-elec" inputmode="decimal" class="${INPUT} mt-1" value="${esc(t.electricityCtPerKwh)}">
          </label>
          <label class="text-zinc-400">Mietwagen Schätzung (km)
            <input id="c-tar-car" inputmode="numeric" class="${INPUT} mt-1" value="${esc(t.carRentalEstimatedKm)}">
          </label>
          <div class="flex items-end">
            <button type="button" id="c-tar-save" class="${BTN} w-full">Tarife speichern</button>
          </div>
        </div>
      </details>`;
  }

  renderAnnualReconciliation() {
    const estEnergy = this.entries.filter(e => e.status === 'estimated' && (e.activity_type === 'heating_gas' || e.activity_type === 'electricity_mix'));
    if (!estEnergy.length) return '';
    return `
      <div class="mb-3 p-3 rounded-lg border border-amber-500/30 bg-amber-500/5 text-xs">
        <div class="font-medium text-amber-300 mb-2">Jahresabrechnung / Zählerstand-Abgleich (Sammel-Reconciliation)</div>
        <div class="grid grid-cols-1 sm:grid-cols-4 gap-2">
          <select id="c-ann-act" class="${INPUT}">
            <option value="heating_gas">Gas (heating_gas)</option>
            <option value="electricity_mix">Strom (electricity_mix)</option>
          </select>
          <input id="c-ann-kwh" inputmode="decimal" class="${INPUT}" placeholder="Echter Jahresverbrauch (kWh)">
          <input id="c-ann-date" type="date" class="${INPUT}" value="${new Date().toISOString().slice(0, 10)}">
          <button type="button" id="c-ann-run" class="${BTN}">Abschläge abgleichen</button>
        </div>
      </div>`;
  }

  bindChartTooltips() {
    const tip = this.container.querySelector('#c-chart-tip');
    if (!tip) return;
    let activeBar = null;
    const hide = () => {
      activeBar = null;
      tip.classList.add('hidden');
    };
    const place = (clientX, clientY) => {
      const pad = 12, rect = tip.getBoundingClientRect();
      const left = Math.min(window.innerWidth - rect.width - pad, Math.max(pad, clientX + pad));
      const top = clientY - rect.height - pad >= pad ? clientY - rect.height - pad : Math.min(window.innerHeight - rect.height - pad, clientY + pad);
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    };
    const show = (g, clientX, clientY) => {
      const title = g.dataset.cTipTitle || '';
      const lines = (g.dataset.cTipLines || '').split('||').filter(Boolean);
      tip.innerHTML = `<div class="font-medium text-zinc-200 mb-0.5">${esc(title)}</div>` +
        lines.map(l => `<div class="font-mono text-[11px] text-zinc-300">${esc(l)}</div>`).join('');
      tip.classList.remove('hidden');
      place(clientX, clientY);
    };
    this.container.querySelectorAll('[data-c-tip-title]').forEach(g => {
      g.addEventListener('mouseenter', e => show(g, e.clientX, e.clientY));
      g.addEventListener('mousemove', e => place(e.clientX, e.clientY));
      g.addEventListener('mouseleave', hide);
      g.addEventListener('click', e => {
        e.stopPropagation();
        if (activeBar === g && !tip.classList.contains('hidden')) return hide();
        activeBar = g;
        const r = g.getBoundingClientRect();
        show(g, e.clientX || (r.left + r.width / 2), e.clientY || r.top);
      });
    });
    if (!this._chartTipOutsideBound) {
      this._chartTipOutsideBound = true;
      document.addEventListener('click', (e) => {
        if (!e.target.closest?.('[data-c-tip-title]')) {
          this.container?.querySelector('#c-chart-tip')?.classList.add('hidden');
        }
      });
    }
  }

  mountEntryPickers() {
    const C = window.FinCarbon;
    const surfaceCls = 'bg-zinc-950 border-zinc-800 hover:border-zinc-600 px-3 py-2 text-sm text-white';
    const mount = (slotId, id, options, value, placeholder = 'Auswählen…') => {
      const slot = this.container.querySelector('#' + slotId);
      if (!slot) return;
      slot.replaceWith(makePicker({
        id,
        options,
        value: value ?? (options[0]?.value || ''),
        placeholder,
        wrapCls: 'mt-1',
        surfaceCls
      }));
    };

    const activeCos = this.costObjects.filter(o => o.status !== 'CLOSED' && o.type !== 'PROFIT_CENTER');
    const coOpts = [
      ...activeCos.filter(o => o.type === 'COST_CENTER').map(o => ({ value: o.id, label: `${o.code} – ${o.name}`, group: 'Kostenstellen' })),
      ...activeCos.filter(o => o.type === 'INTERNAL_ORDER').map(o => ({ value: o.id, label: `${o.code} · ${o.name}`, group: 'Innenaufträge' }))
    ];
    mount('c-co-slot', 'c-co', coOpts, coOpts[0]?.value || '', activeCos.length ? 'Objekt wählen…' : 'Keine Objekte angelegt');

    mount('c-status-slot', 'c-status', [
      { value: 'verified', label: 'Verifiziert (verified)' },
      { value: 'estimated', label: 'Geschätzt (estimated)' }
    ], 'verified');

    if (this.mode === 'flight') {
      const cabinOpts = Object.entries(C.CABIN_LABELS).map(([k, v]) => ({ value: k, label: v }));
      mount('c-cabin-slot', 'c-cabin', cabinOpts, cabinOpts[0]?.value || 'economy');
    } else if (this.mode === 'mobility' || this.mode === 'housing') {
      const actOpts = ACTIVITY_OPTIONS[this.mode].map(o => ({ value: o.value, label: o.label }));
      mount('c-act-slot', 'c-act', actOpts, actOpts[0]?.value || '');
    } else {
      const sectorOpts = Object.entries(C.SECTORS).map(([k, v]) => ({ value: k, label: v }));
      mount('c-sector-slot', 'c-sector', sectorOpts, sectorOpts[0]?.value || 'mobility');
    }
  }

  bind(filteredEntries, range) {
    this.mountEntryPickers();
    const R = window.FinReport;
    const C = window.FinCarbon;

    this.container.querySelectorAll('[data-c-kind]').forEach(b => {
      b.onclick = () => this.setPeriod(b.dataset.cKind);
    });
    this.container.querySelectorAll('[data-c-nav]').forEach(b => {
      b.onclick = () => { this.anchor = R.shiftAnchor(this.kind, this.anchor, Number(b.dataset.cNav)); this.render(); };
    });
    this.container.querySelectorAll('[data-c-chartmode]').forEach(b => {
      b.onclick = () => { this.chartMode = b.dataset.cChartmode; this.render(); };
    });
    this.container.querySelector('#c-toggle-noflights')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.excludeFlights = !this.excludeFlights;
      this.render();
    });

    const budgetInfoBtn = this.container.querySelector('#c-budget-info-btn');
    const budgetInfoPop = this.container.querySelector('#c-budget-info-popover');
    budgetInfoBtn?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.budgetInfoOpen = !this.budgetInfoOpen;
      budgetInfoPop?.classList.toggle('hidden', !this.budgetInfoOpen);
      budgetInfoBtn.setAttribute('aria-expanded', this.budgetInfoOpen ? 'true' : 'false');
    });
    this.container.querySelector('#c-budget-info-close')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.budgetInfoOpen = false;
      budgetInfoPop?.classList.add('hidden');
      budgetInfoBtn?.setAttribute('aria-expanded', 'false');
    });

    this.container.querySelectorAll('[data-c-kpi-info-btn]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const key = btn.dataset.cKpiInfoBtn;
        const next = this.openKpiInfo === key ? null : key;
        this.openKpiInfo = next;
        this.container.querySelectorAll('[data-c-kpi-info-pop]').forEach(p => {
          p.classList.toggle('hidden', p.dataset.cKpiInfoPop !== next);
        });
        this.container.querySelectorAll('[data-c-kpi-info-btn]').forEach(b => {
          b.setAttribute('aria-expanded', b.dataset.cKpiInfoBtn === next ? 'true' : 'false');
        });
      });
    });
    this.container.querySelectorAll('[data-c-kpi-info-close]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.openKpiInfo = null;
        this.container.querySelectorAll('[data-c-kpi-info-pop]').forEach(p => p.classList.add('hidden'));
        this.container.querySelectorAll('[data-c-kpi-info-btn]').forEach(b => b.setAttribute('aria-expanded', 'false'));
      });
    });

    this.container.querySelector('#c-reset-filters')?.addEventListener('click', () => this.resetFilters());
    this.container.querySelector('#c-jump-est')?.addEventListener('click', () => { this.filterStatus = 'estimated'; this.render(); });

    this.container.querySelectorAll('[data-c-pick-sector]').forEach(b => {
      b.onclick = () => {
        const s = b.dataset.cPickSector;
        this.filterSector = this.filterSector === s ? 'all' : s;
        this.render();
      };
    });
    this.container.querySelectorAll('[data-c-pick-source]').forEach(b => {
      b.onclick = () => {
        const s = b.dataset.cPickSource;
        this.filterSource = this.filterSource === s ? 'all' : s;
        this.render();
      };
    });
    this.container.querySelectorAll('[data-c-pick-co]').forEach(b => {
      b.onclick = () => {
        const id = b.dataset.cPickCo;
        if (!id) return;
        this.filterCostObject = this.filterCostObject === id ? 'all' : id;
        this.render();
      };
    });
    this.container.querySelectorAll('[data-c-pick-act]').forEach(b => {
      b.onclick = () => {
        const act = b.dataset.cPickAct;
        if (!act) return;
        this.filterActivity = this.filterActivity === act ? 'all' : act;
        this.render();
      };
    });

    this.container.querySelector('#c-flt-search')?.addEventListener('input', e => {
      this.searchQuery = e.target.value;
      this.journalLimit = 100;
      this.render();
    });
    this.container.querySelector('#c-flt-search-clear')?.addEventListener('click', () => {
      this.searchQuery = '';
      this.render();
    });
    this.container.querySelector('#c-flt-sector')?.addEventListener('change', e => { this.filterSector = e.target.value; this.render(); });
    this.container.querySelector('#c-flt-act')?.addEventListener('change', e => { this.filterActivity = e.target.value; this.render(); });
    this.container.querySelector('#c-flt-source')?.addEventListener('change', e => { this.filterSource = e.target.value; this.render(); });
    this.container.querySelector('#c-flt-co')?.addEventListener('change', e => { this.filterCostObject = e.target.value; this.render(); });
    this.container.querySelector('#c-flt-status')?.addEventListener('change', e => { this.filterStatus = e.target.value; this.render(); });
    this.container.querySelector('#c-flt-fraction')?.addEventListener('change', e => {
      this.filterFraction = e.target.value;
      if (this.filterFraction !== 'all' && this.filterScope === 'all') this.filterScope = 'waste';
      this.render();
    });
    this.container.querySelectorAll('[data-c-flt-scope]').forEach(b => {
      b.onclick = () => {
        this.filterScope = b.dataset.cFltScope;
        if (this.filterScope === 'all') this.filterFraction = 'all';
        this.render();
      };
    });
    this.container.querySelectorAll('[data-c-pick-scope]').forEach(el => {
      const toggle = () => {
        const s = el.dataset.cPickScope;
        this.filterScope = this.filterScope === s ? 'all' : s;
        if (this.filterScope !== 'waste') this.filterFraction = 'all';
        this.render();
      };
      el.addEventListener('click', toggle);
      el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    });
    this.container.querySelectorAll('[data-c-pick-fraction]').forEach(b => {
      b.addEventListener('click', e => {
        e.stopPropagation();
        const f = b.dataset.cPickFraction;
        if (this.filterFraction === f) {
          this.filterFraction = 'all';
        } else {
          this.filterScope = 'waste';
          this.filterFraction = f;
        }
        this.render();
      });
    });

    this.container.querySelector('#c-show-more')?.addEventListener('click', () => {
      this.journalLimit += 150;
      this.render();
    });

    this.container.querySelector('#c-csv-export')?.addEventListener('click', () => {
      if (!filteredEntries.length) return this.onNotify('Keine CO₂e-Buchungen für Export vorhanden.');
      const csv = C.carbonCsv(filteredEntries, this.costObjects);
      const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = Object.assign(document.createElement('a'), {
        href: url,
        download: `stash-co2e-${range.from || 'gesamt'}_${range.to || 'heute'}.csv`
      });
      a.click();
      URL.revokeObjectURL(url);
    });

    this.container.querySelector('#c-json-export')?.addEventListener('click', () => {
      if (!filteredEntries.length) return this.onNotify('Keine CO₂e-Buchungen für Export vorhanden.');
      const json = C.carbonJson(filteredEntries, this.costObjects);
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = Object.assign(document.createElement('a'), {
        href: url,
        download: `stash-co2e-${range.from || 'gesamt'}_${range.to || 'heute'}.json`
      });
      a.click();
      URL.revokeObjectURL(url);
    });

    this.container.querySelector('#c-timeline-import')?.addEventListener('click', () => {
      this.timelineModal.open({
        factors: this.factors,
        costObjects: this.costObjects,
        entries: this.entries
      }).catch(e => this.onNotify('Timeline-Importer konnte nicht geöffnet werden: ' + (e.message || e)));
    });

    this.container.querySelector('#c-backfill')?.addEventListener('click', () => {
      this.backfillFromFinance().catch(e => this.onNotify('Nachbuchen fehlgeschlagen: ' + (e.message || e)));
    });

    this.container.querySelector('#c-reload')?.addEventListener('click', () => {
      this.load().then(() => this.render()).catch(e => this.onNotify('Laden fehlgeschlagen: ' + (e.message || e)));
    });

    this.container.querySelectorAll('details[data-c-sec-key]').forEach(d => {
      d.addEventListener('toggle', () => this.toggleSection(d.dataset.cSecKey, d.open));
    });

    this.container.querySelectorAll('[data-c-mode]').forEach(b => {
      b.onclick = () => { this.mode = b.dataset.cMode; this.render(); };
    });

    this.container.querySelectorAll('#c-date, #c-co, #c-status, #c-from, #c-to, #c-cabin, #c-dist, #c-round, #c-act, #c-qty, #c-sector, #c-manual-type, #c-manual-kg, #c-offset, #c-notes').forEach(el => {
      el.addEventListener('input', () => this.updatePreview());
      el.addEventListener('change', () => this.updatePreview());
    });

    this.container.querySelector('#c-save')?.addEventListener('click', () => {
      this.save().catch(e => this.onNotify('Speichern fehlgeschlagen: ' + (e.message || e)));
    });
    this.container.querySelector('#c-tar-save')?.addEventListener('click', () => this.saveTariffs());
    this.container.querySelector('#c-ann-run')?.addEventListener('click', () => {
      this.runAnnualReconciliation().catch(e => this.onNotify('Abgleich fehlgeschlagen: ' + (e.message || e)));
    });
    this.container.querySelectorAll('[data-c-detail]').forEach(b => {
      b.onclick = () => {
        const next = this.detailId === b.dataset.cDetail ? null : b.dataset.cDetail;
        this.detailId = next;
        if (this.reconcileId && this.reconcileId !== next) this.reconcileId = null;
        this.render();
      };
    });
    this.container.querySelectorAll('[data-c-edit]').forEach(b => {
      b.onclick = () => { this.editId = b.dataset.cEdit; this.render(); };
    });
    this.container.querySelectorAll('[data-c-reverse]').forEach(b => {
      b.onclick = () => this.reverseEntry(b.dataset.cReverse).catch(e => this.onNotify('Storno fehlgeschlagen: ' + (e.message || e)));
    });
    this.container.querySelectorAll('[data-c-reconcile]').forEach(b => {
      b.onclick = () => { this.reconcileId = this.reconcileId === b.dataset.cReconcile ? null : b.dataset.cReconcile; this.render(); };
    });
    this.container.querySelector('[data-c-rec-cancel]')?.addEventListener('click', () => { this.reconcileId = null; this.render(); });
    this.container.querySelectorAll('[data-c-rec-save]').forEach(b => {
      b.onclick = () => this.reconcileOne(b.dataset.cRecSave).catch(e => this.onNotify('Abgleich fehlgeschlagen: ' + (e.message || e)));
    });
    this.container.querySelectorAll('[data-c-del]').forEach(b => {
      b.onclick = () => this.remove(b.dataset.cDel).catch(e => this.onNotify('Löschen fehlgeschlagen: ' + (e.message || e)));
    });

    const editModal = this.container.querySelector('#c-edit-modal');
    if (editModal) {
      const closeEdit = () => { this.editId = null; this.render(); };
      editModal.addEventListener('click', ev => { if (ev.target === editModal) closeEdit(); });
      this.container.querySelector('#c-ed-close')?.addEventListener('click', closeEdit);
      this.container.querySelector('#c-ed-cancel')?.addEventListener('click', closeEdit);
      const recalcEdit = ({ notify = false } = {}) => {
        try {
          const act = this.container.querySelector('#c-ed-act')?.value;
          const unit = this.container.querySelector('#c-ed-unit')?.value;
          const date = this.container.querySelector('#c-ed-date')?.value;
          const qty = parseFloat(String(this.container.querySelector('#c-ed-qty')?.value || '').replace(',', '.'));
          const isOffset = Boolean(this.container.querySelector('#c-ed-offset')?.checked);
          const isCarAct = ['car', 'car_petrol', 'car_diesel'].includes(act);
          const occ = isCarAct ? Math.max(1, Math.floor(Number(this.container.querySelector('#c-ed-occ')?.value) || 1)) : 1;
          const res = C.calcActivity({ category: act, unit, quantity: qty, date, factors: this.factors, isOffset });
          const finalKg = Math.round((res.co2eKg / occ) * 10000) / 10000;
          const kgEl = this.container.querySelector('#c-ed-kg');
          if (kgEl) kgEl.value = String(finalKg);
          if (notify) {
            const occInfo = occ > 1 ? ` ÷ ${occ} Pers.` : '';
            this.onNotify(`Neu berechnet: ${numFmt(finalKg, 2)} kg (Faktor ${numFmt(res.factor, 4)}${occInfo})`);
          }
        } catch (err) {
          if (notify) this.onNotify(err.message || 'Neuberechnung nicht möglich');
        }
      };
      const setEditOccupants = (rawOcc) => {
        const occ = Math.max(1, Math.floor(Number(rawOcc) || 1));
        const occEl = this.container.querySelector('#c-ed-occ');
        if (occEl && Number(occEl.value) !== occ) occEl.value = String(occ);
        this.container.querySelectorAll('[data-c-ed-occ]').forEach(b => {
          const on = Number(b.dataset.cEdOcc) === occ;
          b.className = `px-2.5 py-1 rounded text-xs border transition ${
            on
              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/60 font-semibold'
              : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200'
          }`;
        });
        const notesEl = this.container.querySelector('#c-ed-notes');
        if (notesEl && window.FinTimelineCarbon?.updateNotesOccupants) {
          notesEl.value = window.FinTimelineCarbon.updateNotesOccupants(notesEl.value, occ);
        }
        recalcEdit({ notify: false });
      };
      this.container.querySelector('#c-ed-act')?.addEventListener('change', e => {
        const isCarAct = ['car', 'car_petrol', 'car_diesel'].includes(e.target.value);
        this.container.querySelector('#c-ed-occ-wrap')?.classList.toggle('hidden', !isCarAct);
      });
      this.container.querySelectorAll('[data-c-ed-occ]').forEach(btn => {
        btn.addEventListener('click', () => setEditOccupants(Number(btn.dataset.cEdOcc)));
      });
      this.container.querySelector('#c-ed-occ')?.addEventListener('input', e => {
        setEditOccupants(Number(e.target.value));
      });
      this.container.querySelector('#c-ed-recalc')?.addEventListener('click', () => recalcEdit({ notify: true }));
      this.container.querySelectorAll('[data-c-ed-status]').forEach(btn => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.cEdStatus === 'estimated' ? 'estimated' : 'verified';
          const inputEl = this.container.querySelector('#c-ed-status');
          if (inputEl) inputEl.value = val;
          this.container.querySelectorAll('[data-c-ed-status]').forEach(b => {
            const isActive = b.dataset.cEdStatus === val;
            b.setAttribute('aria-pressed', isActive ? 'true' : 'false');
            b.className = `px-2 py-1.5 rounded text-xs font-medium transition ${
              isActive
                ? (val === 'estimated'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40')
                : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
            }`;
          });
        });
      });
      this.container.querySelector('#c-ed-save')?.addEventListener('click', () => {
        this.saveEdit().catch(e => this.onNotify('Speichern fehlgeschlagen: ' + (e.message || e)));
      });
    }

    this.bindChartTooltips();
  }

  saveTariffs() {
    const num = (id, def) => {
      const v = parseFloat(String(this.container.querySelector('#' + id)?.value || '').replace(',', '.'));
      return Number.isFinite(v) && v > 0 ? v : def;
    };
    const next = {
      gasCtPerKwh: num('c-tar-gas', 11.0),
      electricityCtPerKwh: num('c-tar-elec', 32.0),
      carRentalEstimatedKm: Math.round(num('c-tar-car', 250))
    };
    localStorage.setItem(TARIFF_STORAGE_KEY, JSON.stringify(next));
    this.render();
    this.onNotify('Bank-Import-Tarife gespeichert');
  }

  async reconcileOne(id) {
    const entry = this.entries.find(e => e.id === id);
    if (!entry) return;
    const raw = this.container.querySelector('#c-rec-qty')?.value;
    const qty = parseFloat(String(raw || '').replace(',', '.'));
    if (!Number.isFinite(qty) || qty <= 0) return this.onNotify('Bitte eine gültige Menge > 0 eingeben.');
    const res = window.FinCarbon.calcActivity({
      category: entry.activity_type,
      unit: entry.unit,
      quantity: qty,
      date: entry.booking_date,
      factors: this.factors
    });
    const { data: updated, error } = await this.sb.from('carbon_ledger')
      .update({ quantity: qty, co2e_kg: res.co2eKg, status: 'verified' })
      .eq('id', id)
      .select('id');
    if (error) throw error;
    if (!updated?.length) throw new Error('Eintrag konnte nicht aktualisiert werden (nicht gefunden oder keine Berechtigung).');
    this.reconcileId = null;
    await this.load();
    this.render();
    this.onNotify(`Abgeglichen auf ${numFmt(qty, 1)} ${entry.unit} (${numFmt(res.co2eKg, 1)} kg CO₂e)`);
  }

  async runAnnualReconciliation() {
    const act = this.container.querySelector('#c-ann-act')?.value;
    const kwh = parseFloat(String(this.container.querySelector('#c-ann-kwh')?.value || '').replace(',', '.'));
    const date = this.container.querySelector('#c-ann-date')?.value || new Date().toISOString().slice(0, 10);
    const est = this.entries.filter(e => e.status === 'estimated' && e.activity_type === act);
    if (!est.length) return this.onNotify(`Keine offenen Schätzungen für ${act} vorhanden.`);
    const diff = window.FinCarbon.calcReconciliationDiff({
      estimatedEntries: est,
      actualQuantity: kwh,
      category: act,
      unit: 'kwh',
      date,
      factors: this.factors
    });
    const ids = est.map(e => e.id);
    const { error: updErr } = await this.sb.from('carbon_ledger').update({ status: 'verified' }).in('id', ids);
    if (updErr) throw updErr;
    if (Math.abs(diff.diffKg) >= 0.01) {
      const { error: insErr } = await this.sb.from('carbon_ledger').insert({
        booking_date: date,
        sector: 'housing',
        cost_object_id: est[0].cost_object_id,
        activity_type: act,
        quantity: diff.diffQty,
        unit: 'kwh',
        co2e_kg: diff.diffKg,
        is_offset_or_feedin: diff.diffKg < 0,
        status: 'verified',
        source_system: 'reconciliation',
        notes: `Jahresabrechnung ${act}: Ist ${numFmt(kwh, 0)} kWh vs. Abschläge ${numFmt(diff.estimatedQty, 0)} kWh`
      });
      if (insErr) throw insErr;
    }
    await this.load();
    this.render();
    this.onNotify(`Reconciliation abgeschlossen (${est.length} Abschläge, Differenz ${numFmt(diff.diffKg, 1)} kg CO₂e)`);
  }

  async save() {
    const draft = this.computeDraft();
    if (!draft.booking_date) return this.onNotify('Bitte ein Datum wählen.');
    if (!draft.cost_object_id) return this.onNotify('Bitte ein Kontierungsobjekt wählen.');
    const { preview, ...payload } = draft;
    const { error } = await this.sb.from('carbon_ledger').insert(payload);
    if (error) throw error;
    await this.load();
    this.render();
    this.onNotify(`CO₂e-Buchung (${numFmt(payload.co2e_kg, 1)} kg) gespeichert`);
  }

  async backfillFromFinance() {
    const btn = this.container.querySelector('#c-backfill');
    if (btn) { btn.disabled = true; btn.textContent = 'Prüfe…'; }
    try {
      const C = window.FinCarbon;
      const { data: docs, error } = await this.loadAllPaged(() =>
        this.sb.from('fin_documents')
          .select('id, posting_date, raw_hash, status, source, fin_merchants(name), fin_document_items(account_id, amount, description, cost_object_id)')
          .neq('status', 'reversed')
          .eq('source', 'bank_import')
          .order('posting_date', { ascending: false })
          .order('id')
      );
      if (error) throw error;

      const tariffs = readTariffs();
      const existingRefs = new Set(
        this.entries.filter(e => e.source_system === 'finance_import' && e.source_ref_id).map(e => e.source_ref_id)
      );
      const toInsert = [];
      for (const doc of docs || []) {
        const items = doc.fin_document_items || [];
        const bankItem = items.find(it => /^(10|11|12|21)\d{2}$/.test(String(it.account_id || '')) && it.account_id !== '1900');
        if (!bankItem || Number(bankItem.amount) >= 0) continue;
        const rawHash = doc.raw_hash || doc.id;
        if (existingRefs.has(rawHash)) continue;
        const otherItems = items.filter(it => it !== bankItem);
        const counterparty = doc.fin_merchants?.name || '';
        const purpose = otherItems.map(it => it.description).filter(Boolean).join(' ') || bankItem.description || '';
        const preferredCostObjectId = otherItems.find(it => it.cost_object_id)?.cost_object_id || null;
        const entry = C.matchBankTransactionCarbon(
          { postingDate: doc.posting_date, amount: Number(bankItem.amount), counterparty, purpose, rawHash },
          { costObjects: this.costObjects, factors: this.factors, tariffs, preferredCostObjectId }
        );
        if (!entry) continue;
        existingRefs.add(rawHash);
        toInsert.push(entry);
      }

      if (!toInsert.length) {
        this.onNotify('Keine fehlenden Bahn-/Energie-/Mietwagen-Buchungen in den Bankumsätzen gefunden.');
        return;
      }

      let inserted = 0;
      for (let i = 0; i < toInsert.length; i += 100) {
        const chunk = toInsert.slice(i, i + 100);
        const { error: insErr } = await this.sb.from('carbon_ledger').insert(chunk);
        if (!insErr) {
          inserted += chunk.length;
        } else if (insErr.code === '23505') {
          for (const row of chunk) {
            const { error: rowErr } = await this.sb.from('carbon_ledger').insert(row);
            if (!rowErr) inserted++;
            else if (rowErr.code !== '23505') throw rowErr;
          }
        } else {
          throw insErr;
        }
      }

      await this.load();
      this.render();
      this.onNotify(`${inserted} CO₂e-Buchung${inserted === 1 ? '' : 'en'} aus bestehenden Bankumsätzen nachgetragen`);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Bankumsätze nachbuchen'; }
    }
  }

  async saveEdit() {
    if (!this.editId) return;
    const q = id => this.container.querySelector('#' + id);
    const booking_date = q('c-ed-date')?.value;
    const sector = q('c-ed-sector')?.value;
    const cost_object_id = q('c-ed-co')?.value;
    const activity_type = q('c-ed-act')?.value;
    const quantity = parseFloat(String(q('c-ed-qty')?.value || '').replace(',', '.'));
    const unit = q('c-ed-unit')?.value;
    const co2e_kg = parseFloat(String(q('c-ed-kg')?.value || '').replace(',', '.'));
    const status = q('c-ed-status')?.value || 'verified';
    const is_offset_or_feedin = Boolean(q('c-ed-offset')?.checked) || co2e_kg < 0;
    const notes = q('c-ed-notes')?.value.trim() || null;

    if (!booking_date) return this.onNotify('Bitte ein Datum wählen.');
    if (!cost_object_id) return this.onNotify('Bitte ein Kontierungsobjekt wählen.');
    if (!Number.isFinite(quantity) || quantity <= 0) return this.onNotify('Bitte eine gültige Menge > 0 eingeben.');
    if (!Number.isFinite(co2e_kg)) return this.onNotify('Bitte einen gültigen CO₂e-Wert eingeben.');

    const { data: updated, error } = await this.sb.from('carbon_ledger').update({
      booking_date,
      sector,
      cost_object_id,
      activity_type,
      quantity,
      unit,
      co2e_kg,
      is_offset_or_feedin,
      status,
      notes
    }).eq('id', this.editId).select('id');
    if (error) throw error;
    if (!updated?.length) throw new Error('Eintrag konnte nicht aktualisiert werden (nicht gefunden oder keine Berechtigung).');
    this.editId = null;
    await this.load();
    this.render();
    this.onNotify('CO₂e-Buchung aktualisiert');
  }

  async reverseEntry(id) {
    const entry = this.entries.find(e => e.id === id);
    if (!entry) return;
    const isAmber = entry.source_system === 'amber_inventory';
    const msg = isAmber
      ? `Diese Buchung stammt aus Ember/Amber (${entry.source_ref_id || 'amber_inventory'}).\n\nEs wird eine Gegenbuchung über ${numFmt(-Number(entry.co2e_kg || 0), 2)} kg CO₂e angelegt, sodass die Originalbuchung als Duplikatsperre erhalten bleibt und Ember sie nicht erneut importiert.`
      : `Es wird eine Gegenbuchung über ${numFmt(-Number(entry.co2e_kg || 0), 2)} kg CO₂e mit heutigem/ursprünglichem Buchungsdatum (${entry.booking_date}) angelegt.`;
    if (!await confirmDialog({
      title: 'CO₂e-Buchung stornieren (Gegenbuchung)?',
      message: msg,
      confirmLabel: 'Stornobuchung anlegen',
      danger: false
    })) return;

    const revKg = -Number(entry.co2e_kg || 0);
    const { error } = await this.sb.from('carbon_ledger').insert({
      booking_date: entry.booking_date,
      sector: entry.sector,
      cost_object_id: entry.cost_object_id,
      activity_type: entry.activity_type,
      quantity: Number(entry.quantity || 0),
      unit: entry.unit,
      co2e_kg: revKg,
      is_offset_or_feedin: revKg < 0,
      status: 'verified',
      source_system: 'reconciliation',
      source_ref_id: null,
      notes: `Storno zu ${entry.booking_date} (${window.FinCarbon.activityLabel(entry.activity_type)})${entry.notes ? `: ${entry.notes}` : ''}`
    });
    if (error) throw error;
    await this.load();
    this.render();
    this.onNotify('Stornobuchung angelegt');
  }

  async remove(id) {
    const entry = this.entries.find(e => e.id === id);
    const isAmber = entry?.source_system === 'amber_inventory';
    const message = isAmber
      ? `Hinweis: Diese Buchung stammt aus Ember/Amber (${entry.source_ref_id || 'amber_inventory'}).\n\nWenn du sie löschst, wird sie dauerhaft entfernt und könnte bei einem erneuten Ember-Sync wieder angelegt werden. Alternativ kannst du sie über „Storno“ neutralisieren.`
      : 'Der Eintrag wird dauerhaft aus dem carbon_ledger entfernt.';
    if (!await confirmDialog({
      title: 'CO₂e-Buchung löschen?',
      message,
      confirmLabel: 'Löschen',
      danger: true
    })) return;
    const { error } = await this.sb.from('carbon_ledger').delete().eq('id', id);
    if (error) throw error;
    if (this.detailId === id) this.detailId = null;
    if (this.editId === id) this.editId = null;
    await this.load();
    this.render();
    this.onNotify('CO₂e-Buchung gelöscht');
  }
}

Object.assign(CarbonController.prototype, carbonCardMixins);
