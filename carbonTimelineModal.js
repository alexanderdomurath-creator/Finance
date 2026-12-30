// carbonTimelineModal.js – Interaktiver Google-Timeline-JSON-Importer (Review, Personen-Teiler & Buchung in carbon_ledger)
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const numFmt = (n, d = 2) => Number(n || 0).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });

const MODE_BADGES = {
  car: 'bg-amber-950/70 text-amber-300 border-amber-800/70',
  train: 'bg-emerald-950/70 text-emerald-300 border-emerald-800/70',
  bus: 'bg-sky-950/70 text-sky-300 border-sky-800/70',
  flight: 'bg-rose-950/70 text-rose-300 border-rose-800/70',
  zero: 'bg-zinc-800 text-zinc-300 border-zinc-700'
};

function fmtDateDe(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(isoDate || '–');
}

let leafletPromise = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve, reject) => {
    if (!document.getElementById('tl-leaflet-css')) {
      const link = document.createElement('link');
      link.id = 'tl-leaflet-css';
      link.rel = 'stylesheet';
      link.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css';
      document.head.appendChild(link);
    }
    const script = document.createElement('script');
    script.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js';
    script.async = true;
    script.onload = () => (window.L ? resolve(window.L) : reject(new Error('Leaflet nicht verfügbar')));
    script.onerror = () => {
      leafletPromise = null;
      reject(new Error('Kartenbibliothek konnte nicht geladen werden'));
    };
    document.head.appendChild(script);
  });
  return leafletPromise;
}

export class CarbonTimelineModal {
  constructor({ sb, onNotify, onBooked }) {
    this.sb = sb;
    this.onNotify = onNotify || (m => console.log(m));
    this.onBooked = onBooked || (async () => {});
    this.isOpen = false;
    this.busy = false;
    this.fileName = '';
    this.parseError = '';
    this.parseStats = null;
    this.trips = [];
    this.factors = [];
    this.costObjects = [];
    this.existingRefs = new Set();
    this.costCenterId = '';
    this.internalOrderId = '';
    this.showZeroEmission = false;
    this.dateFrom = '';
    this.dateTo = '';
    this.renderLimit = 250;
    this.expandedTripId = null;
    this.routeCache = new Map();
    this.prevBodyOverflow = '';
    this.miniMap = null;
    this.container = null;
  }

  async open({ factors = [], costObjects = [], entries = [] } = {}) {
    this.isOpen = true;
    this.busy = false;
    this.parseError = '';
    this.fileName = '';
    this.parseStats = null;
    this.trips = [];
    this.expandedTripId = null;
    this.routeCache = new Map();
    this.destroyMiniMap();
    this.prevBodyOverflow = document.body.style.overflow || '';
    document.body.style.overflow = 'hidden';
    this.showZeroEmission = false;
    this.dateFrom = '';
    this.dateTo = '';
    this.renderLimit = 250;
    this.costObjects = costObjects;
    this.existingRefs = new Set(
      (entries || [])
        .filter(e => (e.source_system === 'google_timeline' || e.source_system === 'manual_travel') && e.source_ref_id)
        .map(e => e.source_ref_id)
    );

    // Frische Emissionsfaktoren laden (mit Cache-Fallback auf übergebene Faktoren)
    this.factors = factors;
    try {
      const { data, error } = await this.sb
        .from('emission_factors')
        .select('*')
        .order('valid_from', { ascending: false });
      if (!error && Array.isArray(data)) {
        this.factors = data;
      }
    } catch {
      // Fallback auf vorhandene Faktoren
    }

    const TC = window.FinTimelineCarbon;
    const picked = TC.pickMobilityCostObjects(this.costObjects);
    this.costCenterId = picked.defaultCostCenterId || '';
    this.internalOrderId = '';

    this.ensureContainer();
    this.render();
  }

  destroyMiniMap() {
    if (this.miniMap) {
      try { this.miniMap.remove(); } catch {}
      this.miniMap = null;
    }
  }

  close() {
    this.isOpen = false;
    this.destroyMiniMap();
    document.body.style.overflow = this.prevBodyOverflow || '';
    if (this.container) {
      this.container.remove();
      this.container = null;
    }
  }

  ensureContainer() {
    if (this.container) return;
    const el = document.createElement('div');
    el.id = 'c-timeline-modal-root';
    document.body.appendChild(el);
    this.container = el;
  }

  getActiveCostObjectId() {
    return this.internalOrderId || this.costCenterId || '';
  }

  getVisibleTrips() {
    const TC = window.FinTimelineCarbon;
    if (TC && typeof TC.filterTrips === 'function') {
      return TC.filterTrips(this.trips, {
        dateFrom: this.dateFrom,
        dateTo: this.dateTo,
        includeZeroEmission: this.showZeroEmission
      });
    }
    return this.trips.filter(t => {
      if (!this.showZeroEmission && t.isZeroEmission) return false;
      if (this.dateFrom && t.bookingDate < this.dateFrom) return false;
      if (this.dateTo && t.bookingDate > this.dateTo) return false;
      return true;
    });
  }

  findNearestAirportLabel(coord) {
    const C = window.FinCarbon;
    if (!coord || !C?.AIRPORTS || !C?.haversineKm) return '';
    let best = null;
    for (const [code, [lat, lon, city]] of Object.entries(C.AIRPORTS)) {
      const d = C.haversineKm(coord.lat, coord.lng, lat, lon);
      if (d <= 45 && (!best || d < best.d)) best = { code, city, d };
    }
    return best ? `${best.city} (${best.code})` : '';
  }

  formatEndpoint(trip, side) {
    const coord = side === 'start' ? trip.startCoord : trip.endCoord;
    const hint = side === 'start' ? trip.startHint : trip.endHint;
    if (!coord) {
      return { label: hint || 'Keine Koordinaten im Export', coordText: '', pending: false };
    }
    const coordText = `${coord.lat.toFixed(5)}, ${coord.lng.toFixed(5)}`;
    if (trip.mode === 'flight') {
      const ap = this.findNearestAirportLabel(coord);
      if (ap) return { label: ap, coordText, pending: false };
    }
    const key = `${coord.lat.toFixed(4)},${coord.lng.toFixed(4)}`;
    if (this.routeCache.has(key)) {
      const addr = this.routeCache.get(key);
      return { label: addr || hint || coordText, coordText, pending: false };
    }
    const cached = window.FinTimeline?.getCachedAddress?.(coord.lat, coord.lng);
    if (cached) {
      this.routeCache.set(key, cached);
      return { label: cached, coordText, pending: false };
    }
    return {
      label: hint ? `${hint} (Adresse wird geladen…)` : 'Adresse wird geladen…',
      coordText,
      pending: Boolean(window.FinTimeline?.reverseGeocode)
    };
  }

  buildMapsUrl(trip) {
    if (trip.startCoord && trip.endCoord) {
      const o = `${trip.startCoord.lat},${trip.startCoord.lng}`;
      const d = `${trip.endCoord.lat},${trip.endCoord.lng}`;
      return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(o)}&destination=${encodeURIComponent(d)}`;
    }
    const c = trip.startCoord || trip.endCoord;
    if (!c) return '';
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${c.lat},${c.lng}`)}`;
  }

  async resolveTripRoute(trip) {
    const rev = window.FinTimeline?.reverseGeocode;
    if (!rev || !trip) return;
    const tasks = [];
    for (const coord of [trip.startCoord, trip.endCoord]) {
      if (!coord) continue;
      const key = `${coord.lat.toFixed(4)},${coord.lng.toFixed(4)}`;
      if (this.routeCache.has(key)) continue;
      tasks.push(
        rev(coord.lat, coord.lng)
          .then(addr => this.routeCache.set(key, addr || ''))
          .catch(() => this.routeCache.set(key, ''))
      );
    }
    if (!tasks.length) return;
    await Promise.all(tasks);
    if (this.isOpen && this.expandedTripId === trip.id) {
      this.render();
    }
  }

  calcSummary() {
    const TC = window.FinTimelineCarbon;
    const visible = this.getVisibleTrips();
    let selectedCount = 0;
    let duplicateCount = 0;
    let totalKm = 0;
    let totalCo2eKg = 0;
    let fallbackUsed = false;

    for (const t of visible) {
      if (t.isDuplicate) duplicateCount++;
      if (!t.selected) continue;
      selectedCount++;
      totalKm += t.distanceKmExact;
      const calc = TC.calcTimelineTripCo2e(t, { factors: this.factors, occupants: t.occupants });
      totalCo2eKg += calc.co2eKg;
      if (calc.isFallback) fallbackUsed = true;
    }
    return {
      visibleCount: visible.length,
      selectedCount,
      duplicateCount,
      totalKm,
      totalCo2eKg,
      fallbackUsed
    };
  }

  async handleFile(file) {
    if (!file) return;
    this.busy = true;
    this.parseError = '';
    this.fileName = file.name || 'Timeline.json';
    this.render();

    try {
      const TC = window.FinTimelineCarbon;
      const { trips, stats } = await TC.parseGoogleTimelineJson(file);
      this.parseStats = stats;
      this.renderLimit = 250;
      this.trips = trips.map(t => {
        const isDuplicate = this.existingRefs.has(t.dedupeKey);
        return {
          ...t,
          occupants: 1,
          isDuplicate,
          selected: !isDuplicate && !t.isZeroEmission
        };
      });
    } catch (e) {
      this.trips = [];
      this.parseStats = null;
      this.parseError = e?.message || 'Timeline.json konnte nicht gelesen werden.';
    } finally {
      this.busy = false;
      this.render();
    }
  }

  updateSummaryDom() {
    if (!this.container) return;
    const sum = this.calcSummary();
    const set = (id, val) => {
      const el = this.container.querySelector('#' + id);
      if (el) el.textContent = val;
    };
    set('tl-sum-selected', String(sum.selectedCount));
    set('tl-sum-km', `${numFmt(sum.totalKm, 1)} km`);
    set('tl-sum-co2', `${numFmt(sum.totalCo2eKg, 2)} kg`);

    const btn = this.container.querySelector('#tl-book-btn');
    if (btn) {
      btn.disabled = this.busy || sum.selectedCount === 0 || !this.getActiveCostObjectId();
      btn.textContent = sum.selectedCount > 0
        ? `${sum.selectedCount} Fahrt${sum.selectedCount === 1 ? '' : 'en'} in Carbon Ledger buchen (${numFmt(sum.totalCo2eKg, 1)} kg)`
        : 'Ausgewählte Fahrten in Carbon Ledger buchen';
    }
  }

  setCarOccupants(tripId, occupants) {
    const t = this.trips.find(x => x.id === tripId);
    if (!t || !t.occupantsActive) return;
    const occ = Math.max(1, Math.floor(Number(occupants) || 1));
    t.occupants = occ;

    const TC = window.FinTimelineCarbon;
    const calc = TC.calcTimelineTripCo2e(t, { factors: this.factors, occupants: occ });
    const rowEl = this.container?.querySelector(`[data-tl-row="${CSS.escape(tripId)}"]`);
    if (rowEl) {
      const co2El = rowEl.querySelector('[data-tl-co2]');
      if (co2El) co2El.textContent = `${numFmt(calc.co2eKg, 2)} kg`;
      rowEl.querySelectorAll('[data-tl-occ-btn]').forEach(b => {
        const val = Number(b.dataset.tlOccBtn);
        const active = val === occ;
        b.className = `px-1.5 py-0.5 rounded text-[11px] border transition ${
          active
            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/60 font-semibold'
            : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200'
        }`;
      });
      const inp = rowEl.querySelector('[data-tl-occ-inp]');
      if (inp && Number(inp.value) !== occ) inp.value = String(occ);
    }
    this.updateSummaryDom();
  }

  async bookSelected() {
    const TC = window.FinTimelineCarbon;
    const costObjectId = this.getActiveCostObjectId();
    if (!costObjectId) {
      this.onNotify('Bitte zuerst eine Kostenstelle (z. B. 1200 Mobilität) wählen.');
      return;
    }

    const visible = this.getVisibleTrips();
    const toBook = visible.filter(t => t.selected);
    if (!toBook.length) {
      this.onNotify('Keine Fahrten ausgewählt.');
      return;
    }

    this.busy = true;
    this.render();

    try {
      const rows = toBook.map(t =>
        TC.buildCarbonLedgerRow(t, {
          costObjectId,
          factors: this.factors,
          occupants: t.occupants
        })
      );

      let inserted = 0;
      let skippedDup = 0;
      for (let i = 0; i < rows.length; i += 100) {
        const chunk = rows.slice(i, i + 100);
        const { error } = await this.sb.from('carbon_ledger').insert(chunk);
        if (!error) {
          inserted += chunk.length;
        } else if (error.code === '23505') {
          for (const row of chunk) {
            const { error: rowErr } = await this.sb.from('carbon_ledger').insert(row);
            if (!rowErr) inserted++;
            else if (rowErr.code === '23505') skippedDup++;
            else throw rowErr;
          }
        } else {
          throw error;
        }
      }

      const bookedKg = rows.reduce((s, r) => s + Number(r.co2e_kg || 0), 0);
      this.close();
      await this.onBooked();
      const dupMsg = skippedDup > 0 ? `, ${skippedDup} Duplikat${skippedDup === 1 ? '' : 'e'} übersprungen` : '';
      this.onNotify(`${inserted} Fahrt${inserted === 1 ? '' : 'en'} (${numFmt(bookedKg, 2)} kg CO₂e) gebucht${dupMsg}.`);
    } catch (e) {
      this.busy = false;
      this.render();
      this.onNotify('Buchung fehlgeschlagen: ' + (e?.message || String(e)));
    }
  }

  async mountMiniMap(trip) {
    this.destroyMiniMap();
    if (!trip || (!trip.startCoord && !trip.endCoord)) return;
    const host = this.container?.querySelector('#tl-mini-map');
    if (!host) return;
    try {
      const L = await loadLeaflet();
      if (!this.isOpen || this.expandedTripId !== trip.id) return;
      const el = this.container?.querySelector('#tl-mini-map');
      if (!el) return;
      el.innerHTML = '';

      const map = L.map(el, { zoomControl: true, attributionControl: true });
      this.miniMap = map;
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 18,
        attribution: '&copy; OpenStreetMap'
      }).addTo(map);

      const pts = [];
      if (trip.startCoord) {
        const p = [trip.startCoord.lat, trip.startCoord.lng];
        pts.push(p);
        L.circleMarker(p, { radius: 6, color: '#10b981', fillColor: '#34d399', fillOpacity: 0.95, weight: 2 })
          .bindTooltip('Start', { direction: 'top' })
          .addTo(map);
      }
      if (trip.endCoord) {
        const p = [trip.endCoord.lat, trip.endCoord.lng];
        pts.push(p);
        L.circleMarker(p, { radius: 6, color: '#f59e0b', fillColor: '#fbbf24', fillOpacity: 0.95, weight: 2 })
          .bindTooltip('Ziel', { direction: 'top' })
          .addTo(map);
      }
      if (trip.startCoord && trip.endCoord) {
        L.polyline(pts, {
          color: trip.mode === 'flight' ? '#fb7185' : '#34d399',
          weight: 3,
          opacity: 0.85,
          dashArray: trip.mode === 'flight' ? '6 6' : null
        }).addTo(map);
      }

      if (pts.length === 2 && (pts[0][0] !== pts[1][0] || pts[0][1] !== pts[1][1])) {
        map.fitBounds(pts, { padding: [26, 26], maxZoom: 14 });
      } else if (pts.length >= 1) {
        map.setView(pts[0], 13);
      }
      setTimeout(() => { try { map.invalidateSize(); } catch {} }, 60);
    } catch {
      const el = this.container?.querySelector('#tl-mini-map');
      if (el) el.innerHTML = '<div class="h-full flex items-center justify-center text-xs text-zinc-500 px-3 text-center">Karte konnte nicht geladen werden (Offline?).</div>';
    }
  }

  render() {
    if (!this.isOpen || !this.container) return;
    this.destroyMiniMap();
    const prevTableScroll = this.container.querySelector('#tl-table-scroll')?.scrollTop || 0;
    const prevBodyScroll = this.container.querySelector('#tl-modal-body')?.scrollTop || 0;
    const TC = window.FinTimelineCarbon;
    const picked = TC.pickMobilityCostObjects(this.costObjects);
    const visible = this.getVisibleTrips();
    const shown = visible.slice(0, this.renderLimit);
    const sum = this.calcSummary();

    const activeCoId = this.getActiveCostObjectId();
    const activeCo = this.costObjects.find(c => c.id === activeCoId);
    const coLabel = activeCo ? `${activeCo.code} · ${activeCo.name}` : 'Keine Kostenstelle';

    this.container.innerHTML = `
      <div id="tl-backdrop" class="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5">
        <div role="dialog" aria-modal="true" aria-label="Google Timeline JSON-Importer" style="max-height:92vh;max-height:92dvh" class="relative bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl w-full max-w-5xl flex flex-col overflow-hidden">
          <div class="flex items-center justify-between gap-3 px-4 py-3 border-b border-zinc-800 bg-zinc-950/60">
            <div>
              <h3 class="text-base font-semibold text-zinc-100">Google Timeline JSON-Importer (CO₂e)</h3>
              <p class="text-xs text-zinc-400">Android <span class="font-mono">Timeline.json</span> lokal parsen, PKW-Personen-Teiler setzen &amp; in <span class="font-mono">carbon_ledger</span> verbuchen.</p>
            </div>
            <button type="button" id="tl-close" class="px-2.5 py-1 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 text-sm" ${this.busy ? 'disabled' : ''}>✕</button>
          </div>

          <div id="tl-modal-body" style="min-height:0" class="p-4 space-y-3 overflow-y-auto overscroll-contain flex-1">
            <!-- Datei-Upload & Kontierung -->
            <div class="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <label id="tl-dropzone" class="sm:col-span-5 flex flex-col justify-center items-center gap-1.5 border border-dashed border-zinc-700 hover:border-emerald-500/70 rounded-xl p-3.5 bg-zinc-950/60 cursor-pointer transition text-center">
                <input id="tl-file" type="file" accept=".json,application/json" class="hidden" ${this.busy ? 'disabled' : ''}>
                <span class="text-xs font-medium text-zinc-200">${this.busy ? 'Verarbeite Timeline…' : this.fileName ? `Geladen: ${esc(this.fileName)}` : 'Timeline.json auswählen oder hier ablegen'}</span>
                <span class="text-xs text-zinc-500">Nur lokale Verarbeitung im Browser · kein Datei-Upload</span>
              </label>

              <div class="sm:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-zinc-950/50 border border-zinc-800 rounded-xl p-3">
                <label class="text-xs text-zinc-400">Kostenstelle (Primär)
                  <select id="tl-cc" class="mt-1 bg-zinc-950 border border-zinc-800 rounded px-2.5 py-1.5 text-xs text-white w-full">
                    ${picked.costCenters.length
                      ? picked.costCenters.map(c => `<option value="${esc(c.id)}" ${c.id === this.costCenterId ? 'selected' : ''}>${esc(c.code)} · ${esc(c.name)}</option>`).join('')
                      : '<option value="">Keine aktive Kostenstelle</option>'}
                  </select>
                </label>
                <label class="text-xs text-zinc-400">Stat. Innenauftrag (optional)
                  <select id="tl-io" class="mt-1 bg-zinc-950 border border-zinc-800 rounded px-2.5 py-1.5 text-xs text-white w-full">
                    <option value="">— Kein Innenauftrag —</option>
                    ${picked.internalOrders.map(o => `<option value="${esc(o.id)}" ${o.id === this.internalOrderId ? 'selected' : ''}>${esc(o.code)} · ${esc(o.name)}</option>`).join('')}
                  </select>
                </label>
              </div>
            </div>

            ${this.parseError ? `<div class="rounded-xl border border-rose-800 bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-300">${esc(this.parseError)}</div>` : ''}

            ${this.trips.length ? `
              <!-- KPIs & Massenaktionen -->
              <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                <div class="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2">
                  <div class="text-zinc-500">Fahrten (sichtbar)</div>
                  <div class="text-sm font-semibold text-zinc-100">${sum.visibleCount}</div>
                </div>
                <div class="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2">
                  <div class="text-zinc-500">Ausgewählt</div>
                  <div id="tl-sum-selected" class="text-sm font-semibold text-emerald-400">${sum.selectedCount}</div>
                </div>
                <div class="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2">
                  <div class="text-zinc-500">Duplikate</div>
                  <div class="text-sm font-semibold text-amber-400">${sum.duplicateCount}</div>
                </div>
                <div class="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2">
                  <div class="text-zinc-500">Distanz (Auswahl)</div>
                  <div id="tl-sum-km" class="text-sm font-semibold text-zinc-100">${numFmt(sum.totalKm, 1)} km</div>
                </div>
                <div class="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 col-span-2 sm:col-span-1">
                  <div class="text-zinc-500">Summe CO₂e</div>
                  <div id="tl-sum-co2" class="text-sm font-semibold text-emerald-300">${numFmt(sum.totalCo2eKg, 2)} kg</div>
                </div>
              </div>

              <div class="flex flex-wrap items-center justify-between gap-2 bg-zinc-950/60 border border-zinc-800 rounded-xl px-3 py-2 text-xs">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="text-zinc-400">Zeitraum:</span>
                  <input type="date" id="tl-date-from" value="${esc(this.dateFrom)}" aria-label="Startdatum" class="bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100">
                  <span class="text-zinc-500">–</span>
                  <input type="date" id="tl-date-to" value="${esc(this.dateTo)}" aria-label="Enddatum" class="bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100">
                  <button type="button" id="tl-range-2325" class="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-teal-300 border border-zinc-700">2023–2025</button>
                  <button type="button" id="tl-range-all" class="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700">Alle</button>
                </div>
                <label class="inline-flex items-center gap-1.5 text-zinc-300 cursor-pointer select-none">
                  <input type="checkbox" id="tl-show-zero" class="rounded border-zinc-700 bg-zinc-950" ${this.showZeroEmission ? 'checked' : ''}>
                  <span>Zu Fuß / Fahrrad (0 kg CO₂e) einblenden</span>
                </label>
              </div>

              <div class="flex flex-wrap items-center gap-1.5 bg-zinc-950/40 border border-zinc-800/80 rounded-xl px-3 py-2 text-xs">
                <button type="button" id="tl-car-1" class="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700">Alle PKW: 1 Pers.</button>
                <button type="button" id="tl-car-2" class="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700">Alle PKW: 2 Pers.</button>
                <button type="button" id="tl-uncheck-dup" class="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-amber-300 border border-zinc-700">Duplikate abwählen</button>
                <button type="button" id="tl-sel-all" class="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700">Alle (sichtbar)</button>
                <button type="button" id="tl-sel-none" class="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700">Keine</button>
              </div>

              ${sum.fallbackUsed ? `<div class="text-[11px] text-amber-300/90 px-1">Hinweis: Für mindestens ein Verkehrsmittel (z. B. Bus) wurde der hinterlegte UBA-Fallback-Faktor verwendet, da kein passender Eintrag in <span class="font-mono">emission_factors</span> gefunden wurde.</div>` : ''}

              <!-- Review-Liste -->
              <div class="border border-zinc-800 rounded-xl overflow-hidden">
                <div id="tl-table-scroll" class="overflow-x-auto">
                  <table class="w-full text-xs text-left">
                    <thead class="bg-zinc-950 text-zinc-400 sticky top-0 z-10 border-b border-zinc-800">
                      <tr>
                        <th class="py-2 px-2.5 w-8"></th>
                        <th class="py-2 px-2.5">Datum &amp; Fahrt</th>
                        <th class="py-2 px-2.5">Modus &amp; Kontierung</th>
                        <th class="py-2 px-2.5">Personen (PKW)</th>
                        <th class="py-2 px-2.5 text-right">CO₂e / Details</th>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-zinc-800/80">
                      ${shown.map(t => {
                        const calc = TC.calcTimelineTripCo2e(t, { factors: this.factors, occupants: t.occupants });
                        const badgeCls = MODE_BADGES[t.mode] || MODE_BADGES.zero;
                        const isExp = this.expandedTripId === t.id;
                        const startEp = isExp ? this.formatEndpoint(t, 'start') : null;
                        const endEp = isExp ? this.formatEndpoint(t, 'end') : null;
                        const mapsUrl = isExp ? this.buildMapsUrl(t) : '';
                        return `
                          <tr data-tl-row="${esc(t.id)}" class="hover:bg-zinc-800/35 ${t.isDuplicate ? 'opacity-70' : ''}">
                            <td class="py-2 px-2.5 align-top">
                              <input type="checkbox" data-tl-chk="${esc(t.id)}" ${t.selected ? 'checked' : ''} class="mt-0.5 rounded border-zinc-700 bg-zinc-950">
                            </td>
                            <td class="py-2 px-2.5 align-top">
                              <div class="font-medium text-zinc-100">${esc(fmtDateDe(t.bookingDate))} <span class="text-zinc-500 font-normal">· ${esc(t.timeRange)}</span></div>
                              <div class="text-zinc-400">${esc(t.modeLabel)}-Fahrt · ${numFmt(t.distanceKm, 2)} km
                                ${t.isDuplicate ? '<span class="ml-1.5 px-1.5 py-0.5 rounded bg-amber-950/80 text-amber-300 border border-amber-800/70 text-[10px]">Duplikat</span>' : ''}
                              </div>
                            </td>
                            <td class="py-2 px-2.5 align-top">
                              <span class="inline-block px-1.5 py-0.5 rounded border text-[11px] ${badgeCls}">${esc(t.modeLabel)}</span>
                              <div class="text-xs text-zinc-500 mt-0.5 truncate" style="max-width:13rem" title="${esc(coLabel)}">${esc(coLabel)}</div>
                            </td>
                            <td class="py-2 px-2.5 align-top">
                              ${t.occupantsActive ? `
                                <div class="inline-flex items-center gap-1">
                                  ${[1, 2, 3, 4].map(n => `
                                    <button type="button" data-tl-occ-btn="${n}" data-tl-trip="${esc(t.id)}" class="px-1.5 py-0.5 rounded text-[11px] border transition ${
                                      t.occupants === n
                                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/60 font-semibold'
                                        : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                                    }">${n}</button>
                                  `).join('')}
                                  <input type="number" min="1" max="99" step="1" value="${t.occupants}" data-tl-occ-inp="${esc(t.id)}" title="Anzahl Personen (>= 1)" class="w-11 bg-zinc-950 border border-zinc-800 rounded px-1 py-0.5 text-[11px] text-center text-zinc-200">
                                </div>
                              ` : '<span class="text-zinc-600">—</span>'}
                            </td>
                            <td class="py-2 px-2.5 align-top text-right whitespace-nowrap">
                              <div data-tl-co2 class="font-mono font-medium text-zinc-100">${numFmt(calc.co2eKg, 2)} kg</div>
                              <button type="button" data-tl-detail="${esc(t.id)}" class="text-[11px] text-sky-400 hover:text-sky-300 underline decoration-sky-400/40 underline-offset-2 mt-0.5">
                                ${isExp ? 'Details ▴' : 'Details ▾'}
                              </button>
                            </td>
                          </tr>
                          ${isExp ? `
                            <tr data-tl-detail-row="${esc(t.id)}" class="bg-zinc-950/80">
                              <td colspan="5" class="px-3 py-2.5 text-[11px] text-zinc-300 border-t border-zinc-800/70">
                                <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                  <div class="space-y-1">
                                    <div class="text-zinc-400 font-medium">Strecke (Drilldown)</div>
                                    <div><span class="text-zinc-500">Von:</span> <span class="text-zinc-100">${esc(startEp.label)}</span>${startEp.coordText ? ` <span class="text-zinc-500 font-mono">(${esc(startEp.coordText)})</span>` : ''}</div>
                                    <div><span class="text-zinc-500">Nach:</span> <span class="text-zinc-100">${esc(endEp.label)}</span>${endEp.coordText ? ` <span class="text-zinc-500 font-mono">(${esc(endEp.coordText)})</span>` : ''}</div>
                                    ${mapsUrl ? `<div><a href="${esc(mapsUrl)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 underline underline-offset-2">Route in Google Maps öffnen ↗</a></div>` : ''}
                                  </div>
                                  <div class="space-y-1">
                                    <div class="text-zinc-400 font-medium">Messwerte &amp; CO₂e-Berechnung</div>
                                    <div><span class="text-zinc-500">Distanz:</span> ${numFmt(t.distanceMeters, 0)} m (${numFmt(t.distanceKmExact, 3)} km) · <span class="text-zinc-500">Typ:</span> <span class="font-mono">${esc(t.rawType)}</span></div>
                                    <div><span class="text-zinc-500">Faktor:</span> ${numFmt(calc.factor, 3)} kg/km (${calc.isFallback ? 'UBA-Fallback' : esc(calc.sourceCategory)})${t.occupantsActive ? ` ÷ ${calc.occupants} Pers.` : ''} = <span class="font-mono text-zinc-100">${numFmt(calc.co2eKg, 4)} kg</span></div>
                                    <div class="text-zinc-500 truncate" title="${esc(t.dedupeKey)}">Referenz: <span class="font-mono">${esc(t.dedupeKey)}</span> · ${esc(t.startTime)} → ${esc(t.endTime)}</div>
                                  </div>
                                </div>
                                ${(t.startCoord || t.endCoord) ? `
                                  <div id="tl-mini-map" style="height:180px" class="w-full rounded-lg border border-zinc-800 bg-zinc-900 overflow-hidden mt-2.5 flex items-center justify-center text-xs text-zinc-500">
                                    Lade OpenStreetMap-Vorschau…
                                  </div>
                                ` : ''}
                              </td>
                            </tr>
                          ` : ''}
                        `;
                      }).join('')}
                    </tbody>
                  </table>
                </div>
                ${visible.length > shown.length ? `
                  <div class="px-3 py-2 bg-zinc-950 border-t border-zinc-800 flex items-center justify-between text-xs text-zinc-400">
                    <span>Zeige ${shown.length} von ${visible.length} Fahrten</span>
                    <button type="button" id="tl-more" class="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700">Weitere 250 anzeigen</button>
                  </div>
                ` : ''}
              </div>
            ` : (!this.parseError && !this.busy ? `
              <div class="text-xs text-zinc-500 text-center py-6 border border-zinc-800/60 rounded-xl bg-zinc-950/30">
                Wähle eine exportierte Google-Maps-<span class="font-mono">Timeline.json</span> aus (<span class="font-mono">semanticSegments</span>), um Fahrten zu prüfen.
              </div>
            ` : '')}
          </div>

          <button type="button" id="tl-float-top" title="Nach oben scrollen" style="bottom:4.25rem;right:1.25rem" class="hidden absolute z-20 px-2.5 py-1 rounded-full bg-zinc-900/95 hover:bg-zinc-800 text-zinc-200 border border-zinc-700 shadow-lg text-xs backdrop-blur-sm">↑ Nach oben</button>
          <div class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-zinc-800 bg-zinc-950/60">
            <span class="text-[11px] text-zinc-500">${this.parseStats ? `Segmente gesamt: ${this.parseStats.totalSegments} · erkannt: ${this.parseStats.parsedCount}` : 'Sektor: Mobilität · Quelle: google_timeline'}</span>
            <div class="flex items-center gap-2">
              ${this.trips.length ? '<button type="button" id="tl-back-to-top" class="px-2.5 py-1.5 rounded-xl text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700" title="Zurück zum Anfang der Vorschau">↑ Nach oben</button>' : ''}
              <button type="button" id="tl-cancel" class="px-3 py-1.5 rounded-xl text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700" ${this.busy ? 'disabled' : ''}>Abbrechen</button>
              <button type="button" id="tl-book-btn" class="stash-brand-grad font-semibold rounded-xl px-3.5 py-1.5 text-xs transition hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed" ${this.busy || sum.selectedCount === 0 || !activeCoId ? 'disabled' : ''}>
                ${sum.selectedCount > 0 ? `${sum.selectedCount} Fahrt${sum.selectedCount === 1 ? '' : 'en'} in Carbon Ledger buchen (${numFmt(sum.totalCo2eKg, 1)} kg)` : 'Ausgewählte Fahrten in Carbon Ledger buchen'}
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    this.bind();
    const tbl = this.container.querySelector('#tl-table-scroll');
    const body = this.container.querySelector('#tl-modal-body');
    if (tbl && prevTableScroll) tbl.scrollTop = prevTableScroll;
    if (body && prevBodyScroll) body.scrollTop = prevBodyScroll;
    if (this.expandedTripId) {
      const expTrip = this.trips.find(x => x.id === this.expandedTripId);
      if (expTrip) this.mountMiniMap(expTrip);
    }
  }

  bind() {
    if (!this.container) return;
    const q = sel => this.container.querySelector(sel);

    q('#tl-close')?.addEventListener('click', () => !this.busy && this.close());
    q('#tl-cancel')?.addEventListener('click', () => !this.busy && this.close());
    q('#tl-backdrop')?.addEventListener('click', e => {
      if (e.target?.id === 'tl-backdrop' && !this.busy) this.close();
    });

    const fileInput = q('#tl-file');
    fileInput?.addEventListener('change', e => {
      const f = e.target?.files?.[0];
      if (f) this.handleFile(f);
    });

    const dz = q('#tl-dropzone');
    if (dz) {
      dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('border-emerald-500'); });
      dz.addEventListener('dragleave', () => dz.classList.remove('border-emerald-500'));
      dz.addEventListener('drop', e => {
        e.preventDefault();
        dz.classList.remove('border-emerald-500');
        const f = e.dataTransfer?.files?.[0];
        if (f) this.handleFile(f);
      });
    }

    q('#tl-cc')?.addEventListener('change', e => { this.costCenterId = e.target.value; this.render(); });
    q('#tl-io')?.addEventListener('change', e => { this.internalOrderId = e.target.value; this.render(); });
    q('#tl-date-from')?.addEventListener('change', e => { this.dateFrom = e.target.value || ''; this.renderLimit = 250; this.render(); });
    q('#tl-date-to')?.addEventListener('change', e => { this.dateTo = e.target.value || ''; this.renderLimit = 250; this.render(); });
    q('#tl-range-2325')?.addEventListener('click', () => { this.dateFrom = '2023-01-01'; this.dateTo = '2025-12-31'; this.renderLimit = 250; this.render(); });
    q('#tl-range-all')?.addEventListener('click', () => { this.dateFrom = ''; this.dateTo = ''; this.renderLimit = 250; this.render(); });
    q('#tl-show-zero')?.addEventListener('change', e => { this.showZeroEmission = e.target.checked; this.render(); });

    q('#tl-car-1')?.addEventListener('click', () => {
      this.trips.forEach(t => { if (t.occupantsActive) t.occupants = 1; });
      this.render();
    });
    q('#tl-car-2')?.addEventListener('click', () => {
      this.trips.forEach(t => { if (t.occupantsActive) t.occupants = 2; });
      this.render();
    });
    q('#tl-uncheck-dup')?.addEventListener('click', () => {
      this.trips.forEach(t => { if (t.isDuplicate) t.selected = false; });
      this.render();
    });
    q('#tl-sel-all')?.addEventListener('click', () => {
      const visible = new Set(this.getVisibleTrips().map(t => t.id));
      this.trips.forEach(t => { if (visible.has(t.id)) t.selected = true; });
      this.render();
    });
    q('#tl-sel-none')?.addEventListener('click', () => {
      this.trips.forEach(t => { t.selected = false; });
      this.render();
    });
    q('#tl-more')?.addEventListener('click', () => {
      this.renderLimit += 250;
      this.render();
    });

    this.container.querySelectorAll('[data-tl-chk]').forEach(chk => {
      chk.addEventListener('change', e => {
        const t = this.trips.find(x => x.id === e.target.dataset.tlChk);
        if (t) t.selected = e.target.checked;
        this.updateSummaryDom();
      });
    });

    this.container.querySelectorAll('[data-tl-occ-btn]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.setCarOccupants(btn.dataset.tlTrip, Number(btn.dataset.tlOccBtn));
      });
    });

    this.container.querySelectorAll('[data-tl-occ-inp]').forEach(inp => {
      inp.addEventListener('input', e => {
        this.setCarOccupants(e.target.dataset.tlOccInp, Number(e.target.value));
      });
    });

    this.container.querySelectorAll('[data-tl-detail]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.tlDetail;
        this.expandedTripId = this.expandedTripId === id ? null : id;
        this.render();
        if (this.expandedTripId === id) {
          const trip = this.trips.find(x => x.id === id);
          if (trip) this.resolveTripRoute(trip);
        }
      });
    });

    const scrollToTop = () => {
      q('#tl-modal-body')?.scrollTo({ top: 0, behavior: 'smooth' });
    };
    q('#tl-back-to-top')?.addEventListener('click', scrollToTop);
    q('#tl-float-top')?.addEventListener('click', scrollToTop);

    const bodyScroll = q('#tl-modal-body');
    const floatTop = q('#tl-float-top');
    if (bodyScroll && floatTop) {
      const syncFloat = () => floatTop.classList.toggle('hidden', bodyScroll.scrollTop < 120);
      bodyScroll.addEventListener('scroll', syncFloat, { passive: true });
      syncFloat();
    }

    q('#tl-book-btn')?.addEventListener('click', () => this.bookSelected());
  }
}
