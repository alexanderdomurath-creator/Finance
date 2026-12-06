// carbonView.js – Tab „CO₂e“: CO₂-Cockpit (Sektor, Kostenträger, Status, Quelle, Verlauf), Rechner & Ledger
import { confirmDialog } from './confirmDialog.js?v=20261206-166';
import { makePicker, closePicker } from './picker.js?v=20261206-166';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const numFmt = (n, d = 1) => Number(n || 0).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const fmtCo2 = kg => Math.abs(Number(kg || 0)) >= 1000 ? `${numFmt(Number(kg) / 1000, 2)} t` : `${numFmt(kg, 1)} kg`;

const CARD = 'bg-zinc-900 border border-zinc-800 rounded-xl p-4';
const TILE = 'bg-zinc-950 border border-zinc-800 rounded-lg p-3';
const INPUT = 'bg-zinc-950 border border-zinc-800 rounded px-3 py-2 text-sm text-white w-full';
const BTN = 'bg-emerald-600 hover:bg-emerald-500 rounded px-3 py-2 text-sm text-white font-medium disabled:opacity-40 disabled:cursor-not-allowed';
const SEG_ON = 'bg-emerald-600 text-white';
const SEG_OFF = 'text-zinc-400 hover:text-white';

const KINDS = [['month', 'Monat'], ['quarter', 'Quartal'], ['year', 'Jahr'], ['last12', '12 Monate'], ['all', 'Gesamt']];
const nowMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

const SECTOR_COLORS = {
  mobility: { hex: '#38bdf8', bg: 'bg-sky-400', text: 'text-sky-300' },
  housing: { hex: '#f59e0b', bg: 'bg-amber-500', text: 'text-amber-300' },
  nutrition: { hex: '#10b981', bg: 'bg-emerald-500', text: 'text-emerald-300' },
  consumption: { hex: '#a78bfa', bg: 'bg-violet-400', text: 'text-violet-300' }
};

const SOURCE_BADGES = {
  amber_inventory: { short: 'Amber', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  finance_import: { short: 'Bank', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' },
  manual_travel: { short: 'Manuell', cls: 'bg-zinc-800 text-zinc-300 border-zinc-700' },
  reconciliation: { short: 'Abgleich', cls: 'bg-violet-500/15 text-violet-300 border-violet-500/30' }
};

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
    this.filterStatus = 'all'; // 'all' | 'verified' | 'estimated'
    this.filterSector = 'all'; // 'all' | 'mobility' | 'housing' | 'nutrition' | 'consumption'
    this.filterSource = 'all'; // 'all' | 'amber_inventory' | 'finance_import' | 'manual_travel' | 'reconciliation'
    this.filterCostObject = 'all';
    this.journalLimit = 100;

    // Rechner-State
    this.mode = 'flight';
    this.reconcileId = null;

    try { this.collapsed = new Set(JSON.parse(localStorage.getItem(COLLAPSED_STORAGE_KEY) || '[]')); }
    catch { this.collapsed = new Set(); }
  }

  async init(containerEl) {
    this.container = containerEl;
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
          .select('id, posting_date, status, fin_document_items(account_id, amount, cost_object_id)')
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
    this.financeDocs = docRes.data || [];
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

  setPeriod(kind) {
    this.kind = kind;
    const cur = nowMonth();
    if (kind === 'last12' || kind === 'all') this.anchor = cur;
    else if (this.anchor > cur) this.anchor = cur;
    this.render();
  }

  hasActiveFilters() {
    return this.filterStatus !== 'all' || this.filterSector !== 'all' || this.filterSource !== 'all' || this.filterCostObject !== 'all';
  }

  resetFilters() {
    this.filterStatus = 'all';
    this.filterSector = 'all';
    this.filterSource = 'all';
    this.filterCostObject = 'all';
    this.render();
  }

  render() {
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

    const periodEntries = this.entries.filter(e =>
      (!range.from || e.booking_date >= range.from) && (!range.to || e.booking_date <= range.to)
    );
    const filteredEntries = periodEntries.filter(e => {
      if (this.filterStatus !== 'all' && e.status !== this.filterStatus) return false;
      if (this.filterSector !== 'all' && e.sector !== this.filterSector) return false;
      if (this.filterSource !== 'all' && e.source_system !== this.filterSource) return false;
      if (this.filterCostObject !== 'all' && e.cost_object_id !== this.filterCostObject) return false;
      return true;
    });

    const sum = C.summarizeCarbon(filteredEntries, {
      costObjects: this.costObjects,
      financeDocs: this.financeDocs,
      periodStart: range.from,
      periodEnd: range.to
    });
    const periodEstCount = periodEntries.filter(e => e.status === 'estimated').length;

    const seriesFrom = range.kind === 'all'
      ? R.addMonths(range.toMonth, -Math.min(35, Math.max(11, R.monthRange(range.fromMonth, range.toMonth).length - 1)))
      : range.kind === 'last12' ? range.fromMonth
      : range.kind === 'year' ? range.fromMonth
      : R.addMonths(range.toMonth, -11);
    const series = C.monthlyCarbonSeries(filteredEntries, seriesFrom, range.toMonth);

    const verifiedCount = sum.byStatus.verified.count;
    const verifiedPct = sum.entryCount > 0 ? Math.round((verifiedCount / sum.entryCount) * 100) : 100;
    const annualScale = this.kind === 'month' ? 1 / 12 : this.kind === 'quarter' ? 0.25 : 1;
    const deRefTons = C.DE_AVG_TONS * annualScale;
    const targetRefTons = C.TARGET_15C_TONS * annualScale;
    const pctDe = deRefTons > 0 ? Math.min(100, Math.round((sum.netTons / deRefTons) * 100)) : 0;

    const coById = new Map(this.costObjects.map(c => [c.id, c]));
    const today = new Date().toISOString().slice(0, 10);
    const activeCos = this.costObjects.filter(o => o.status !== 'CLOSED' && o.type !== 'PROFIT_CENTER');

    const airportList = Object.entries(C.AIRPORTS)
      .map(([code, [, , city]]) => `<option value="${code}">${code} – ${esc(city)}</option>`)
      .join('');

    this.container.innerHTML = `
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-2">
            ${canNav ? `<button data-c-nav="-1" class="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800" aria-label="Zurück">‹</button>` : ''}
            <h2 class="text-base font-medium text-zinc-100 min-w-[8rem] text-center">${esc(range.label)}</h2>
            ${canNav ? `<button data-c-nav="1" ${atEnd ? 'disabled' : ''} class="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 disabled:opacity-30" aria-label="Weiter">›</button>` : ''}
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <div class="flex bg-zinc-950 p-1 rounded-lg border border-zinc-800 text-xs">
              ${KINDS.map(([k, l]) => `<button data-c-kind="${k}" class="px-2.5 py-1 rounded ${this.kind === k ? SEG_ON : SEG_OFF}">${l}</button>`).join('')}
            </div>
          </div>
        </div>

        ${this.hasActiveFilters() ? this.renderActiveFilterBar(coById) : ''}

        ${periodEstCount > 0 && this.filterStatus !== 'estimated' ? `
          <button id="c-jump-est" class="w-full text-left bg-amber-500/10 border border-amber-500/30 text-amber-300 rounded-xl px-4 py-2.5 text-xs hover:bg-amber-500/15 flex items-center justify-between gap-2">
            <span><b>${periodEstCount} geschätzte Buchung${periodEstCount === 1 ? '' : 'en'}</b> (${esc(range.label)}) – Abschläge oder Mietwagen können mit Zählerstand/km abgeglichen werden.</span>
            <span class="underline shrink-0">Nur Schätzungen →</span>
          </button>` : ''}

        <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div class="${TILE}">
            <div class="text-[11px] uppercase tracking-wider text-zinc-500">Brutto · ${esc(range.label)}</div>
            <div class="text-lg font-mono font-semibold text-white mt-0.5">${fmtCo2(sum.grossKg)}</div>
            <div class="text-[11px] text-zinc-500">${sum.entryCount} Buchung${sum.entryCount === 1 ? '' : 'en'} · Ziel ${numFmt(targetRefTons, 2)} t</div>
          </div>
          <div class="${TILE}">
            <div class="text-[11px] uppercase tracking-wider text-zinc-500">Netto · ${esc(range.label)}</div>
            <div class="text-lg font-mono font-semibold ${sum.netTons <= targetRefTons ? 'text-emerald-400' : 'text-amber-300'} mt-0.5">${fmtCo2(sum.netKg)}</div>
            <div class="w-full bg-zinc-800 h-1.5 rounded-full mt-1.5 overflow-hidden">
              <div class="h-full ${sum.netTons <= targetRefTons ? 'bg-emerald-500' : 'bg-amber-400'}" style="width:${pctDe}%"></div>
            </div>
            <div class="text-[11px] text-zinc-500 mt-1">${pctDe}% des DE-Schnitts${sum.offsetKg > 0 ? ` (−${numFmt(sum.offsetKg, 0)} kg Offset)` : ''}</div>
          </div>
          <div class="${TILE}">
            <div class="text-[11px] uppercase tracking-wider text-zinc-500">Datenqualität</div>
            <div class="text-lg font-mono font-semibold ${sum.estimatedCount ? 'text-amber-300' : 'text-emerald-400'} mt-0.5">${verifiedPct} % verifiziert</div>
            <div class="w-full bg-zinc-800 h-1.5 rounded-full mt-1.5 overflow-hidden flex">
              <div class="bg-emerald-500 h-full" style="width:${verifiedPct}%"></div>
              <div class="bg-amber-500 h-full" style="width:${100 - verifiedPct}%"></div>
            </div>
            <div class="text-[11px] text-zinc-500 mt-1">${verifiedCount} verified · ${sum.estimatedCount} estimated</div>
          </div>
          <div class="${TILE}">
            <div class="text-[11px] uppercase tracking-wider text-zinc-500">Intensität</div>
            <div class="text-lg font-mono font-semibold text-white mt-0.5">${sum.kgPerEur != null ? `${numFmt(sum.kgPerEur, 2)} kg/€` : '–'}</div>
            <div class="text-[11px] text-zinc-500">${sum.kgPer1000Income != null ? `${numFmt(sum.kgPer1000Income, 1)} kg / 1.000 € Eink.` : 'Noch keine Einkünfte'}</div>
          </div>
        </div>

        ${this.collapsibleCard(
          'sec:c-chart',
          '<h3 class="font-medium text-zinc-100">CO₂e-Verlauf je Monat</h3>',
          this.renderChart(series, range),
          {
            rightHtml: `<div class="flex flex-wrap items-center gap-3 text-xs">
              <div class="flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800" onclick="event.stopPropagation()">
                <button type="button" data-c-chartmode="sector" class="px-2 py-0.5 rounded ${this.chartMode === 'sector' ? SEG_ON : SEG_OFF}">Sektoren</button>
                <button type="button" data-c-chartmode="status" class="px-2 py-0.5 rounded ${this.chartMode === 'status' ? SEG_ON : SEG_OFF}">Status</button>
              </div>
              ${this.renderChartLegend()}
            </div>`
          }
        )}

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
          <div class="space-y-4">
            ${this.collapsibleCard('sec:c-sector', `<h3 class="font-medium text-zinc-100">Nach Sektor (${esc(range.label)})</h3>`, this.renderSectorCard(sum))}
            ${this.collapsibleCard('sec:c-source', `<h3 class="font-medium text-zinc-100">Nach Datenquelle &amp; Status</h3>`, this.renderSourceCard(sum))}
          </div>
          <div class="space-y-4">
            ${this.collapsibleCard('sec:c-co', `<h3 class="font-medium text-zinc-100">Nach Kostenträger (CO-PA)</h3>`, this.renderCostObjectCard(sum))}
            ${this.collapsibleCard('sec:c-act', `<h3 class="font-medium text-zinc-100">Top-Aktivitäten</h3>`, this.renderActivityCard(sum))}
          </div>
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
                <button type="button" data-c-mode="${k}" class="px-2.5 py-1 rounded-lg text-xs border ${this.mode === k ? 'bg-emerald-600 border-emerald-500 text-white' : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:bg-zinc-800'}">${label}</button>
              `).join('')}
            </div>`
          }
        )}

        <datalist id="iata-airports">${airportList}</datalist>

        ${this.collapsibleCard(
          'sec:c-journal',
          `<h3 class="font-medium text-zinc-100">CO₂e-Journal (${filteredEntries.length})</h3>`,
          this.renderJournalBody(filteredEntries, periodEstCount, coById, range),
          {
            rightHtml: `<div class="flex items-center gap-2" onclick="event.stopPropagation()">
              <button type="button" id="c-backfill" class="px-2.5 py-1 rounded text-xs bg-zinc-800 hover:bg-zinc-700 text-sky-300 border border-zinc-700">Bankumsätze nachbuchen</button>
              <button type="button" id="c-csv-export" class="px-2.5 py-1 rounded text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700">CSV-Export</button>
              <button type="button" id="c-reload" class="px-2.5 py-1 rounded text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700">Neu laden</button>
            </div>`
          }
        )}
      </div>
      <div id="c-chart-tip" class="pointer-events-none fixed z-50 hidden px-2.5 py-1.5 rounded-lg bg-zinc-950/95 border border-zinc-700 shadow-xl text-xs text-zinc-100 whitespace-nowrap"></div>
    `;

    this.bind(filteredEntries, range);
    this.updatePreview();
  }

  renderActiveFilterBar(coById) {
    const C = window.FinCarbon;
    const pills = [];
    if (this.filterSector !== 'all') pills.push(`Sektor: ${C.SECTORS[this.filterSector] || this.filterSector}`);
    if (this.filterSource !== 'all') pills.push(`Quelle: ${C.sourceLabel(this.filterSource)}`);
    if (this.filterStatus !== 'all') pills.push(`Status: ${this.filterStatus}`);
    if (this.filterCostObject !== 'all') {
      const co = coById.get(this.filterCostObject);
      pills.push(`Objekt: ${co ? co.code : this.filterCostObject}`);
    }
    return `
      <div class="flex flex-wrap items-center justify-between gap-2 bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-3 py-2 text-xs text-emerald-200">
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="text-emerald-400 font-medium">Aktive Filter:</span>
          ${pills.map(p => `<span class="px-2 py-0.5 rounded bg-zinc-900/90 border border-emerald-500/30">${esc(p)}</span>`).join('')}
        </div>
        <button type="button" id="c-reset-filters" class="underline text-emerald-300 hover:text-white">Filter zurücksetzen</button>
      </div>`;
  }

  renderChartLegend() {
    if (this.chartMode === 'status') {
      return `<div class="flex gap-3 text-zinc-400">
        <span class="flex items-center gap-1"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-emerald-500"></i>verified</span>
        <span class="flex items-center gap-1"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-amber-500"></i>estimated</span>
      </div>`;
    }
    return `<div class="flex flex-wrap gap-2.5 text-zinc-400">
      <span class="flex items-center gap-1"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-sky-400"></i>Mobilität</span>
      <span class="flex items-center gap-1"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-amber-500"></i>Wohnen</span>
      <span class="flex items-center gap-1"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-emerald-500"></i>Ernährung</span>
      <span class="flex items-center gap-1"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-violet-400"></i>Konsum</span>
    </div>`;
  }

  renderChart(series, range) {
    const R = window.FinReport;
    const C = window.FinCarbon;
    const total = series.reduce((a, s) => a + s.grossKg, 0);
    if (!series.length || total === 0) {
      return '<p class="text-sm text-zinc-500 py-6 text-center">Noch keine CO₂e-Buchungen im Zeitraum.</p>';
    }
    const max = Math.max(10, ...series.map(s => s.grossKg));
    const W = 640, H = 195, pl = 8, pr = 8, pt = 10, pb = 24;
    const bw = (W - pl - pr) / series.length;
    const y = v => pt + (H - pt - pb) * (1 - Math.max(0, v) / max);
    const inRange = m => m >= range.fromMonth && m <= range.toMonth;
    const monthlyBudget = Math.round((C.TARGET_15C_TONS * 1000) / 12);

    const bars = series.map((s, i) => {
      const x = pl + i * bw;
      const w = Math.max(4, Math.min(34, bw * 0.56));
      const bx = x + (bw - w) / 2;
      const o = inRange(s.month) ? 1 : 0.35;

      const segments = this.chartMode === 'status'
        ? [
            { val: Math.max(0, s.verifiedKg), color: '#10b981', label: 'Verifiziert' },
            { val: Math.max(0, s.estimatedKg), color: '#f59e0b', label: 'Geschätzt' }
          ]
        : [
            { val: s.bySector.mobility, color: SECTOR_COLORS.mobility.hex, label: 'Mobilität' },
            { val: s.bySector.housing, color: SECTOR_COLORS.housing.hex, label: 'Wohnen' },
            { val: s.bySector.nutrition, color: SECTOR_COLORS.nutrition.hex, label: 'Ernährung' },
            { val: s.bySector.consumption, color: SECTOR_COLORS.consumption.hex, label: 'Konsum' }
          ];

      let curTop = H - pb;
      const rects = segments.filter(seg => seg.val > 0).map(seg => {
        const segH = (H - pt - pb) * (seg.val / max);
        curTop -= segH;
        return `<rect x="${bx.toFixed(1)}" y="${curTop.toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(1, segH).toFixed(1)}" rx="1.5" fill="${seg.color}"/>`;
      }).join('');

      const tipLines = [
        `Brutto: ${numFmt(s.grossKg, 1)} kg`,
        s.offsetKg > 0 ? `Offset: −${numFmt(s.offsetKg, 1)} kg` : null,
        `Netto: ${numFmt(s.netKg, 1)} kg (${s.count} Buch.)`,
        ...segments.filter(seg => seg.val > 0).map(seg => `${seg.label}: ${numFmt(seg.val, 1)} kg`)
      ].filter(Boolean).join('||');

      return `<g opacity="${o}" class="group/bar cursor-default" data-c-tip-title="${esc(R.monthLabel(s.month))}" data-c-tip-lines="${esc(tipLines)}">
        <rect x="${x.toFixed(1)}" y="${pt}" width="${bw.toFixed(1)}" height="${H - pt - pb}" rx="3" fill="#27272a" class="opacity-0 group-hover/bar:opacity-40 transition-opacity"/>
        ${rects}
        <text x="${(x + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="${series.length > 18 ? 8 : 10}" fill="#71717a">${R.monthShort(s.month)}${s.month.endsWith('-01') || i === 0 ? ' ' + s.month.slice(2, 4) : ''}</text>
      </g>`;
    }).join('');

    const gridV = [0.5, 1].map(f => `<line x1="${pl}" x2="${W - pr}" y1="${y(max * f).toFixed(1)}" y2="${y(max * f).toFixed(1)}" stroke="#27272a" stroke-dasharray="3 3"/>
      <text x="${W - pr}" y="${(y(max * f) - 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#52525b">${numFmt(max * f, 0)} kg</text>`).join('');

    const budgetLine = monthlyBudget <= max
      ? `<line x1="${pl}" x2="${W - pr}" y1="${y(monthlyBudget).toFixed(1)}" y2="${y(monthlyBudget).toFixed(1)}" stroke="#10b981" stroke-opacity="0.5" stroke-dasharray="4 3"/>
         <text x="${pl + 2}" y="${(y(monthlyBudget) - 3).toFixed(1)}" font-size="9" fill="#10b981">1,5°-Ziel (~${monthlyBudget} kg/M)</text>`
      : '';

    return `<svg viewBox="0 0 ${W} ${H}" class="w-full h-auto" role="img" aria-label="Balkendiagramm CO₂e je Monat">${gridV}${budgetLine}<line x1="${pl}" x2="${W - pr}" y1="${H - pb}" y2="${H - pb}" stroke="#3f3f46"/>${bars}</svg>`;
  }

  renderSectorCard(sum) {
    const C = window.FinCarbon;
    return `<div class="space-y-2.5 text-sm">
      ${Object.entries(C.SECTORS).map(([k, label]) => {
        const s = sum.bySector[k];
        const share = sum.grossKg > 0 ? Math.round((s.grossKg / sum.grossKg) * 100) : 0;
        const col = SECTOR_COLORS[k] || SECTOR_COLORS.consumption;
        const active = this.filterSector === k;
        return `
          <button type="button" data-c-pick-sector="${k}" class="w-full text-left rounded-lg p-1.5 -mx-1.5 transition-colors ${active ? 'bg-zinc-800/80 ring-1 ring-emerald-500/40' : 'hover:bg-zinc-800/40'}">
            <div class="flex justify-between items-center text-xs mb-1 gap-2">
              <span class="flex items-center gap-1.5 text-zinc-200">
                <i class="inline-block w-2 h-2 rounded-full ${col.bg}"></i>
                ${esc(label)}
                <span class="text-zinc-500">(${s.count})</span>
              </span>
              <span class="font-mono text-zinc-200">${numFmt(s.grossKg, 1)} kg <span class="text-zinc-500">(${share}%)</span></span>
            </div>
            <div class="w-full bg-zinc-800 h-1.5 rounded-full overflow-hidden">
              <div class="${col.bg} h-full" style="width:${share}%"></div>
            </div>
          </button>`;
      }).join('')}
    </div>`;
  }

  renderSourceCard(sum) {
    const entries = Object.values(sum.bySource).sort((a, b) => b.grossKg - a.grossKg);
    if (!entries.length) return '<p class="text-xs text-zinc-500">Noch keine Buchungen im Zeitraum.</p>';
    return `<div class="divide-y divide-zinc-800/80 text-xs">
      ${entries.map(s => {
        const badge = SOURCE_BADGES[s.source] || { short: s.source, cls: 'bg-zinc-800 text-zinc-300 border-zinc-700' };
        const active = this.filterSource === s.source;
        return `
          <button type="button" data-c-pick-source="${esc(s.source)}" class="w-full text-left py-2 px-1.5 -mx-1.5 rounded flex items-center justify-between gap-2 ${active ? 'bg-zinc-800/80' : 'hover:bg-zinc-800/40'}">
            <div class="flex items-center gap-2 min-w-0">
              <span class="px-1.5 py-0.5 rounded border text-[10px] shrink-0 ${badge.cls}">${esc(badge.short)}</span>
              <span class="text-zinc-200 truncate">${esc(s.label)}</span>
              <span class="text-zinc-500">(${s.count})</span>
            </div>
            <div class="text-right shrink-0 font-mono">
              <span class="text-zinc-100">${numFmt(s.netKg, 1)} kg</span>
              ${s.estimatedCount > 0 ? `<span class="text-amber-400 ml-1.5">${s.estimatedCount} est.</span>` : ''}
            </div>
          </button>`;
      }).join('')}
    </div>`;
  }

  renderCostObjectCard(sum) {
    if (!sum.byCostObject.length) return '<p class="text-xs text-zinc-500">Noch keine CO₂e-Buchungen im Zeitraum.</p>';
    return `<div class="divide-y divide-zinc-800/80 text-xs">
      ${sum.byCostObject.map(r => {
        const active = this.filterCostObject === r.costObjectId;
        const typeTag = r.type === 'INTERNAL_ORDER' ? 'IA' : 'KST';
        return `
          <button type="button" data-c-pick-co="${esc(r.costObjectId || '')}" class="w-full text-left py-2 px-1.5 -mx-1.5 rounded flex items-center justify-between gap-2 ${active ? 'bg-zinc-800/80' : 'hover:bg-zinc-800/40'}">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="px-1 py-0.5 rounded text-[9px] bg-zinc-800 text-zinc-400 border border-zinc-700">${typeTag}</span>
                <span class="font-mono text-white">${esc(r.code)}</span>
                <span class="text-zinc-400 truncate">${esc(r.name)}</span>
              </div>
              <div class="text-[11px] text-zinc-500 mt-0.5">
                ${r.count} Buchung${r.count === 1 ? '' : 'en'}
                ${r.estimatedCount > 0 ? ` · <span class="text-amber-400">${r.estimatedCount} geschätzt</span>` : ''}
              </div>
            </div>
            <div class="text-right shrink-0 font-mono">
              <div class="text-zinc-100">${numFmt(r.netKg, 1)} kg</div>
              ${r.spendEur > 0 ? `<div class="text-[11px] text-zinc-500">${eur(r.spendEur)} · ${numFmt(r.kgPerEur, 2)} kg/€</div>` : ''}
            </div>
          </button>`;
      }).join('')}
    </div>`;
  }

  renderActivityCard(sum) {
    if (!sum.byActivity.length) return '<p class="text-xs text-zinc-500">Noch keine Aktivitäten im Zeitraum.</p>';
    const top = sum.byActivity.slice(0, 8);
    return `<div class="divide-y divide-zinc-800/80 text-xs">
      ${top.map(a => {
        const share = sum.grossKg > 0 ? Math.round((a.grossKg / sum.grossKg) * 100) : 0;
        const col = SECTOR_COLORS[a.sector] || SECTOR_COLORS.consumption;
        return `
          <div class="py-1.5 flex items-center justify-between gap-2">
            <div class="min-w-0 flex items-center gap-2">
              <i class="inline-block w-2 h-2 rounded-full shrink-0 ${col.bg}"></i>
              <div class="min-w-0">
                <div class="text-zinc-200 truncate">${esc(a.label)}</div>
                <div class="text-[11px] text-zinc-500 font-mono">${numFmt(a.quantity, 1)} ${esc(a.unit)} · ${a.count}×</div>
              </div>
            </div>
            <div class="text-right shrink-0 font-mono">
              <span class="text-zinc-100">${numFmt(a.netKg, 1)} kg</span>
              <span class="text-zinc-500 ml-1">(${share}%)</span>
            </div>
          </div>`;
      }).join('')}
    </div>`;
  }

  renderJournalBody(visibleEntries, periodEstCount, coById, range) {
    const C = window.FinCarbon;
    const activeCoList = this.costObjects.filter(o => o.type !== 'PROFIT_CENTER');
    const shown = visibleEntries.slice(0, this.journalLimit);

    return `
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3 text-xs">
        <select id="c-flt-sector" class="${INPUT} py-1.5 text-xs">
          <option value="all">Alle Sektoren</option>
          ${Object.entries(C.SECTORS).map(([k, v]) => `<option value="${k}" ${this.filterSector === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}
        </select>
        <select id="c-flt-source" class="${INPUT} py-1.5 text-xs">
          <option value="all">Alle Quellen</option>
          ${Object.entries(C.SOURCE_LABELS).map(([k, v]) => `<option value="${k}" ${this.filterSource === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}
        </select>
        <select id="c-flt-co" class="${INPUT} py-1.5 text-xs">
          <option value="all">Alle Kostenträger</option>
          ${activeCoList.map(o => `<option value="${esc(o.id)}" ${this.filterCostObject === o.id ? 'selected' : ''}>${esc(o.code)} · ${esc(o.name)}</option>`).join('')}
        </select>
        <select id="c-flt-status" class="${INPUT} py-1.5 text-xs">
          <option value="all" ${this.filterStatus === 'all' ? 'selected' : ''}>Alle Status</option>
          <option value="verified" ${this.filterStatus === 'verified' ? 'selected' : ''}>Nur verified</option>
          <option value="estimated" ${this.filterStatus === 'estimated' ? 'selected' : ''}>Nur estimated (${periodEstCount})</option>
        </select>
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
            const badge = SOURCE_BADGES[e.source_system] || { short: e.source_system || '–', cls: 'bg-zinc-800 text-zinc-300 border-zinc-700' };
            return `
              <div class="py-2.5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="font-mono text-xs text-zinc-400">${esc(e.booking_date)}</span>
                      <span class="font-mono text-xs text-white">${esc(co?.code || '–')}</span>
                      <span class="px-1.5 py-0.5 rounded text-[10px] border ${badge.cls}" title="${esc(e.source_ref_id || '')}">${esc(badge.short)}</span>
                      <span class="px-1.5 py-0.5 rounded text-[10px] border ${isEst ? 'bg-amber-500/15 text-amber-300 border-amber-500/30' : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'}">${isEst ? 'estimated' : 'verified'}</span>
                      <span class="text-xs text-zinc-400">${esc(C.SECTORS[e.sector] || e.sector)}</span>
                    </div>
                    <div class="text-xs text-zinc-300 mt-0.5">
                      <span>${esc(C.activityLabel(e.activity_type))}</span> · <span class="font-mono">${numFmt(e.quantity, 2)} ${esc(e.unit)}</span>
                      ${e.notes ? `<span class="text-zinc-500"> · ${esc(e.notes)}</span>` : ''}
                    </div>
                  </div>
                  <div class="flex items-center gap-2 shrink-0">
                    <span class="font-mono text-sm font-medium ${isOff ? 'text-emerald-400' : 'text-zinc-100'}">${numFmt(e.co2e_kg, 2)} kg</span>
                    ${isEst ? `<button type="button" data-c-reconcile="${esc(e.id)}" class="text-xs px-2 py-1 rounded border border-amber-700 bg-amber-950/40 hover:bg-amber-900/50 text-amber-300">Abgleichen</button>` : ''}
                    ${isEst ? `<button type="button" data-c-verify="${esc(e.id)}" class="text-xs px-2 py-1 rounded border border-emerald-700 bg-emerald-950/50 hover:bg-emerald-900/60 text-emerald-300">Verifizieren</button>` : ''}
                    <button type="button" data-c-del="${esc(e.id)}" class="text-xs px-2 py-1 rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-red-300">Löschen</button>
                  </div>
                </div>
                ${showRec ? `
                  <div class="mt-2 p-2.5 rounded-lg bg-zinc-950 border border-zinc-800 flex flex-wrap items-center gap-2 text-xs">
                    <span class="text-zinc-400">Echte Menge (${esc(e.unit)}):</span>
                    <input id="c-rec-qty" inputmode="decimal" class="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-white w-28" value="${esc(e.quantity)}">
                    <button type="button" data-c-rec-save="${esc(e.id)}" class="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white">Übernehmen &amp; verifizieren</button>
                    <button type="button" data-c-rec-cancel class="px-2 py-1 rounded bg-zinc-800 text-zinc-300">Abbrechen</button>
                  </div>` : ''}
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
      g.addEventListener('mouseleave', () => tip.classList.add('hidden'));
    });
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

    this.container.querySelector('#c-flt-sector')?.addEventListener('change', e => { this.filterSector = e.target.value; this.render(); });
    this.container.querySelector('#c-flt-source')?.addEventListener('change', e => { this.filterSource = e.target.value; this.render(); });
    this.container.querySelector('#c-flt-co')?.addEventListener('change', e => { this.filterCostObject = e.target.value; this.render(); });
    this.container.querySelector('#c-flt-status')?.addEventListener('change', e => { this.filterStatus = e.target.value; this.render(); });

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
    this.container.querySelectorAll('[data-c-reconcile]').forEach(b => {
      b.onclick = () => { this.reconcileId = this.reconcileId === b.dataset.cReconcile ? null : b.dataset.cReconcile; this.render(); };
    });
    this.container.querySelector('[data-c-rec-cancel]')?.addEventListener('click', () => { this.reconcileId = null; this.render(); });
    this.container.querySelectorAll('[data-c-rec-save]').forEach(b => {
      b.onclick = () => this.reconcileOne(b.dataset.cRecSave).catch(e => this.onNotify('Abgleich fehlgeschlagen: ' + (e.message || e)));
    });
    this.container.querySelectorAll('[data-c-verify]').forEach(b => {
      b.onclick = () => this.verify(b.dataset.cVerify).catch(e => this.onNotify('Verifizieren fehlgeschlagen: ' + (e.message || e)));
    });
    this.container.querySelectorAll('[data-c-del]').forEach(b => {
      b.onclick = () => this.remove(b.dataset.cDel).catch(e => this.onNotify('Löschen fehlgeschlagen: ' + (e.message || e)));
    });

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
    const { error } = await this.sb.from('carbon_ledger')
      .update({ quantity: qty, co2e_kg: res.co2eKg, status: 'verified' })
      .eq('id', id);
    if (error) throw error;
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

  async verify(id) {
    const { error } = await this.sb.from('carbon_ledger').update({ status: 'verified' }).eq('id', id);
    if (error) throw error;
    await this.load();
    this.render();
    this.onNotify('Buchung als verifiziert markiert');
  }

  async remove(id) {
    if (!await confirmDialog({
      title: 'CO₂e-Buchung löschen?',
      message: 'Der Eintrag wird dauerhaft aus dem carbon_ledger entfernt.',
      confirmLabel: 'Löschen',
      danger: true
    })) return;
    const { error } = await this.sb.from('carbon_ledger').delete().eq('id', id);
    if (error) throw error;
    await this.load();
    this.render();
    this.onNotify('CO₂e-Buchung gelöscht');
  }
}
