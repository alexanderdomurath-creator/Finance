// carbonView.js – Tab „CO₂e“: Manueller CO₂e-Rechner (IATA-Flug, Auto, Energie), CO-PA-Auswertung & Ledger
import { confirmDialog } from './confirmDialog.js?v=66';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const numFmt = (n, d = 1) => Number(n || 0).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });

const CARD = 'bg-zinc-900 border border-zinc-800 rounded-xl p-4';
const INPUT = 'bg-zinc-950 border border-zinc-800 rounded px-3 py-2 text-sm text-white w-full';
const BTN = 'bg-emerald-600 hover:bg-emerald-500 rounded px-3 py-2 text-sm text-white font-medium disabled:opacity-40 disabled:cursor-not-allowed';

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
        ${visibleEntries.length ? `
          <div class="divide-y divide-zinc-800/80 text-sm">
            ${visibleEntries.slice(0, 100).map(e => {
              const co = coById.get(e.cost_object_id);
              const isEst = e.status === 'estimated';
              const isOff = e.is_offset_or_feedin || Number(e.co2e_kg) < 0;
              return `
                <div class="py-2.5 flex flex-wrap items-center justify-between gap-2">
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
                    ${isEst ? `<button type="button" data-c-verify="${esc(e.id)}" class="text-xs px-2 py-1 rounded border border-emerald-700 bg-emerald-950/50 hover:bg-emerald-900/60 text-emerald-300">Verifizieren</button>` : ''}
                    <button type="button" data-c-del="${esc(e.id)}" class="text-xs px-2 py-1 rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-red-300">Löschen</button>
                  </div>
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
    this.container.querySelectorAll('[data-c-verify]').forEach(b => {
      b.onclick = () => this.verify(b.dataset.cVerify).catch(e => this.onNotify('Verifizieren fehlgeschlagen: ' + (e.message || e)));
    });
    this.container.querySelectorAll('[data-c-del]').forEach(b => {
      b.onclick = () => this.remove(b.dataset.cDel).catch(e => this.onNotify('Löschen fehlgeschlagen: ' + (e.message || e)));
    });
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
