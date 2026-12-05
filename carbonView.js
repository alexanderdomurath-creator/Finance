// carbonView.js – Tab „CO₂e“: Manueller CO₂e-Rechner (IATA-Flug, Auto, Energie), CO-PA-Auswertung & Ledger
import { confirmDialog } from './confirmDialog.js?v=67';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const numFmt = (n, d = 1) => Number(n || 0).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });

const CARD = 'bg-zinc-900 border border-zinc-800 rounded-xl p-4';
const INPUT = 'bg-zinc-950 border border-zinc-800 rounded px-3 py-2 text-sm text-white w-full';
const BTN = 'bg-emerald-600 hover:bg-emerald-500 rounded px-3 py-2 text-sm text-white font-medium disabled:opacity-40 disabled:cursor-not-allowed';

const TARIFF_STORAGE_KEY = 'stash_carbon_tariffs_v1';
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
    this.mode = 'flight';
    this.filterStatus = 'all'; // 'all' | 'estimated'
    this.year = new Date().getFullYear();
    this.reconcileId = null;
  }

  async init(containerEl) {
    this.container = containerEl;
    containerEl.innerHTML = `<div class="text-sm text-zinc-400">Lade CO₂e-Daten…</div>`;
    await this.load();
    this.render();
  }

  async load() {
    const [ledRes, facRes, coRes, docRes] = await Promise.all([
      this.sb.from('carbon_ledger').select('*').order('booking_date', { ascending: false }).order('created_at', { ascending: false }),
      this.sb.from('emission_factors').select('*').order('valid_from', { ascending: false }),
      this.sb.from('fin_cost_objects').select('*').order('code'),
      this.sb.from('fin_documents')
        .select('id, posting_date, status, fin_document_items(account_id, amount, cost_object_id)')
        .neq('status', 'reversed')
        .gte('posting_date', `${this.year}-01-01`)
        .lte('posting_date', `${this.year}-12-31`)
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
  }

  render() {
    if (!this.available) {
      this.container.innerHTML = `<div class="${CARD} text-sm text-amber-400">
        CO₂e-Ledger nicht verfügbar (${esc(this.error)}). Bitte zuerst <span class="font-mono">supabase/co2-carbon-ledger.sql</span> im Supabase SQL-Editor ausführen.
      </div>`;
      return;
    }

    const C = window.FinCarbon;
    const periodStart = `${this.year}-01-01`;
    const periodEnd = `${this.year}-12-31`;
    const sum = C.summarizeCarbon(this.entries, {
      costObjects: this.costObjects,
      financeDocs: this.financeDocs,
      periodStart,
      periodEnd
    });

    const today = new Date().toISOString().slice(0, 10);
    const activeCos = this.costObjects.filter(o => o.status !== 'CLOSED' && o.type !== 'PROFIT_CENTER');
    const ksts = activeCos.filter(o => o.type === 'COST_CENTER');
    const ios = activeCos.filter(o => o.type === 'INTERNAL_ORDER');
    const coOpts = (ksts.length
      ? `<optgroup label="Kostenstellen">${ksts.map(o => `<option value="${esc(o.id)}" data-sector="${esc(o.default_sector || '')}">${esc(o.code)} – ${esc(o.name)}</option>`).join('')}</optgroup>`
      : '') +
      (ios.length
        ? `<optgroup label="Innenaufträge">${ios.map(o => `<option value="${esc(o.id)}" data-sector="${esc(o.default_sector || '')}">${esc(o.code)} · ${esc(o.name)}</option>`).join('')}</optgroup>`
        : '');

    const airportList = Object.entries(C.AIRPORTS)
      .map(([code, [, , city]]) => `<option value="${code}">${code} – ${esc(city)}</option>`)
      .join('');

    const visibleEntries = this.entries.filter(e => this.filterStatus === 'all' || e.status === 'estimated');
    const coById = new Map(this.costObjects.map(c => [c.id, c]));

    const pctDe = Math.min(100, Math.round((sum.netTons / C.DE_AVG_TONS) * 100));

    this.container.innerHTML = `
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        <div class="${CARD}">
          <div class="text-xs text-zinc-400">Brutto ${this.year}</div>
          <div class="text-xl font-semibold text-white mt-1">${numFmt(sum.grossTons, 2)} t CO₂e</div>
          <div class="text-[11px] text-zinc-500 mt-1">DE-Ø: ${numFmt(C.DE_AVG_TONS, 1)} t · Ziel: ${numFmt(C.TARGET_15C_TONS, 1)} t</div>
        </div>
        <div class="${CARD}">
          <div class="text-xs text-zinc-400">Netto ${this.year}</div>
          <div class="text-xl font-semibold ${sum.netTons <= C.TARGET_15C_TONS ? 'text-emerald-400' : 'text-amber-300'} mt-1">${numFmt(sum.netTons, 2)} t CO₂e</div>
          <div class="w-full bg-zinc-800 h-1.5 rounded-full mt-2 overflow-hidden">
            <div class="h-full ${sum.netTons <= C.TARGET_15C_TONS ? 'bg-emerald-500' : 'bg-amber-400'}" style="width:${pctDe}%"></div>
          </div>
          <div class="text-[11px] text-zinc-500 mt-1">${pctDe}% des DE-Schnitts${sum.offsetKg > 0 ? ` (−${numFmt(sum.offsetKg, 0)} kg Offset)` : ''}</div>
        </div>
        <div class="${CARD}">
          <div class="text-xs text-zinc-400">Intensität (${this.year})</div>
          <div class="text-xl font-semibold text-white mt-1">${sum.kgPerEur != null ? `${numFmt(sum.kgPerEur, 2)} kg/€` : '–'}</div>
          <div class="text-[11px] text-zinc-500 mt-1">${sum.kgPer1000Income != null ? `${numFmt(sum.kgPer1000Income, 1)} kg / 1.000 € Eink.` : 'Noch keine Einkünfte'}</div>
        </div>
        <div class="${CARD}">
          <div class="text-xs text-zinc-400">Reconciliation</div>
          <div class="text-xl font-semibold ${sum.estimatedCount ? 'text-amber-400' : 'text-emerald-400'} mt-1">${sum.estimatedCount}</div>
          <div class="text-[11px] text-zinc-500 mt-1">offene Schätzungen (estimated)</div>
        </div>
      </div>

      <div class="${CARD} mb-4">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 class="font-medium">CO₂e-Buchung erfassen</h2>
          <div class="flex flex-wrap gap-1.5">
            ${Object.entries(MODES).map(([k, label]) => `
              <button type="button" data-c-mode="${k}" class="px-2.5 py-1 rounded-lg text-xs border ${this.mode === k ? 'bg-emerald-600 border-emerald-500 text-white' : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:bg-zinc-800'}">${label}</button>
            `).join('')}
          </div>
        </div>

        <datalist id="iata-airports">${airportList}</datalist>
        <div class="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
          <label class="text-xs text-zinc-400 sm:col-span-2">Datum
            <input id="c-date" type="date" class="${INPUT} mt-1" value="${today}">
          </label>
          <label class="text-xs text-zinc-400 sm:col-span-2">Kontierungsobjekt (KST / IA)
            <select id="c-co" class="${INPUT} mt-1">${coOpts || '<option value="">Keine Objekte angelegt</option>'}</select>
          </label>
          <label class="text-xs text-zinc-400 sm:col-span-2">Status
            <select id="c-status" class="${INPUT} mt-1">
              <option value="verified">Verifiziert (verified)</option>
              <option value="estimated">Geschätzt (estimated)</option>
            </select>
          </label>
          ${this.renderModeFields()}
          <input id="c-notes" class="${INPUT} col-span-2 sm:col-span-6" placeholder="Notiz (optional, z. B. Flugnummer, Zählerstand, Reise)">
        </div>

        <div class="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div id="c-preview" class="text-xs text-zinc-400"></div>
          <button id="c-save" class="${BTN}" ${activeCos.length ? '' : 'disabled'}>CO₂e-Buchung speichern</button>
        </div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4">
        <div class="${CARD}">
          <h3 class="font-medium text-sm mb-2">Sektoren (${this.year})</h3>
          <div class="space-y-2 text-sm">
            ${Object.entries(C.SECTORS).map(([k, label]) => {
              const s = sum.bySector[k];
              const share = sum.grossKg > 0 ? Math.round((s.grossKg / sum.grossKg) * 100) : 0;
              return `
                <div>
                  <div class="flex justify-between text-xs mb-1">
                    <span class="text-zinc-300">${label}</span>
                    <span class="font-mono text-zinc-200">${numFmt(s.grossKg, 1)} kg (${share}%)</span>
                  </div>
                  <div class="w-full bg-zinc-800 h-1.5 rounded-full overflow-hidden">
                    <div class="bg-emerald-500 h-full" style="width:${share}%"></div>
                  </div>
                </div>`;
            }).join('')}
          </div>
        </div>

        <div class="${CARD}">
          <h3 class="font-medium text-sm mb-2">CO-PA nach Kontierungsobjekt (${this.year})</h3>
          ${sum.byCostObject.length ? `
            <div class="divide-y divide-zinc-800/80 text-xs">
              ${sum.byCostObject.map(r => `
                <div class="py-1.5 flex items-center justify-between gap-2">
                  <div class="min-w-0">
                    <span class="font-mono text-white">${esc(r.code)}</span>
                    <span class="text-zinc-400 ml-1">${esc(r.name)}</span>
                  </div>
                  <div class="text-right shrink-0 font-mono">
                    <span class="text-zinc-200">${numFmt(r.netKg, 1)} kg</span>
                    ${r.spendEur > 0 ? `<span class="text-zinc-500 ml-2">${eur(r.spendEur)} · ${numFmt(r.kgPerEur, 2)} kg/€</span>` : ''}
                  </div>
                </div>`).join('')}
            </div>` : '<p class="text-xs text-zinc-500">Noch keine CO₂e-Buchungen in diesem Jahr.</p>'}
        </div>
      </div>

      <div class="${CARD}">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 class="font-medium text-sm">CO₂e-Journal (${visibleEntries.length})</h3>
          <div class="flex gap-1.5 text-xs">
            <button type="button" data-c-filter="all" class="px-2.5 py-1 rounded border ${this.filterStatus === 'all' ? 'bg-emerald-600 border-emerald-500 text-white' : 'bg-zinc-950 border-zinc-800 text-zinc-300'}">Alle</button>
            <button type="button" data-c-filter="estimated" class="px-2.5 py-1 rounded border ${this.filterStatus === 'estimated' ? 'bg-amber-600 border-amber-500 text-white' : 'bg-zinc-950 border-zinc-800 text-zinc-300'}">Nur Schätzungen (${sum.estimatedCount})</button>
          </div>
        </div>
        ${this.renderTariffSettings()}
        ${this.filterStatus === 'estimated' && sum.estimatedCount > 0 ? this.renderAnnualReconciliation() : ''}
        ${visibleEntries.length ? `
          <div class="divide-y divide-zinc-800/80 text-sm">
            ${visibleEntries.slice(0, 100).map(e => {
              const co = coById.get(e.cost_object_id);
              const isEst = e.status === 'estimated';
              const isOff = e.is_offset_or_feedin || Number(e.co2e_kg) < 0;
              const showRec = this.reconcileId === e.id;
              return `
                <div class="py-2.5">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="min-w-0">
                      <div class="flex flex-wrap items-center gap-2">
                        <span class="font-mono text-xs text-zinc-400">${esc(e.booking_date)}</span>
                        <span class="font-mono text-xs text-white">${esc(co?.code || '–')}</span>
                        <span class="px-1.5 py-0.5 rounded text-[10px] border ${isEst ? 'bg-amber-500/15 text-amber-300 border-amber-500/30' : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'}">${isEst ? 'estimated' : 'verified'}</span>
                        <span class="text-xs text-zinc-400">${esc(C.SECTORS[e.sector] || e.sector)}</span>
                      </div>
                      <div class="text-xs text-zinc-300 mt-0.5">
                        <span class="font-mono">${esc(e.activity_type)}</span> · ${numFmt(e.quantity, 2)} ${esc(e.unit)}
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
          </div>` : '<p class="text-xs text-zinc-500">Keine Einträge für diesen Filter.</p>'}
      </div>
    `;

    this.bind();
    this.updatePreview();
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
          <select id="c-cabin" class="${INPUT} mt-1">
            ${Object.entries(C.CABIN_LABELS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}
          </select>
        </label>
        <label class="text-xs text-zinc-400 sm:col-span-1">Distanz km (Fallback)
          <input id="c-dist" inputmode="decimal" class="${INPUT} mt-1" placeholder="auto">
        </label>
        <label class="flex items-center gap-2 text-xs text-zinc-300 sm:col-span-1 pt-5">
          <input id="c-round" type="checkbox" class="rounded bg-zinc-950 border-zinc-700"> Hin &amp; Rück
        </label>`;
    }
    if (this.mode === 'mobility' || this.mode === 'housing') {
      const opts = ACTIVITY_OPTIONS[this.mode];
      return `
        <label class="text-xs text-zinc-400 sm:col-span-3">Aktivität &amp; Einheit
          <select id="c-act" class="${INPUT} mt-1">
            ${opts.map(o => `<option value="${o.value}">${esc(o.label)}</option>`).join('')}
          </select>
        </label>
        <label class="text-xs text-zinc-400 sm:col-span-3">Menge (km / Liter / kWh)
          <input id="c-qty" inputmode="decimal" class="${INPUT} mt-1" placeholder="z. B. 45">
        </label>`;
    }
    return `
      <label class="text-xs text-zinc-400 sm:col-span-2">Sektor
        <select id="c-sector" class="${INPUT} mt-1">
          ${Object.entries(C.SECTORS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}
        </select>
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

  bind() {
    this.container.querySelectorAll('[data-c-mode]').forEach(b => {
      b.onclick = () => { this.mode = b.dataset.cMode; this.render(); };
    });
    this.container.querySelectorAll('[data-c-filter]').forEach(b => {
      b.onclick = () => { this.filterStatus = b.dataset.cFilter; this.render(); };
    });
    this.container.querySelectorAll('input, select').forEach(el => {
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
