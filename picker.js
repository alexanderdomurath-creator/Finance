// picker.js – Eigenes Auswahlmenü im App-Design (statt nativem <select>): Button + durchsuchbare Liste.
// Gibt ein Element zurück, das ein verstecktes <input> mit dem gewählten Wert enthält.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let openPicker = null;
export function closePicker() {
  if (openPicker) {
    openPicker.close();
    openPicker = null;
  }
}

const DEFAULT_FACETS = [
  { key: 'month', allLabel: 'Alle Monate', sort: 'desc' },
  { key: 'cc', allLabel: 'Alle Kostenstellen', sort: 'asc' },
  { key: 'year', allLabel: 'Alle Jahre', sort: 'desc' },
  { key: 'status', allLabel: 'Alle Status', sort: 'asc' }
];

export function makePicker({
  id = '',
  cls = '',
  options = [],
  value = '',
  placeholder = 'Auswählen…',
  wrapCls = '',
  btnCls = '',
  surfaceCls = 'bg-zinc-900 border-zinc-700 hover:border-zinc-500 px-2 py-1.5',
  multi = false,
  filters = null
}) {
  const wrap = document.createElement('div');
  wrap.className = wrapCls;
  const input = document.createElement('input');
  input.type = 'hidden';
  if (id) input.id = id;
  if (cls) input.className = cls;
  const selected = new Set(multi ? (Array.isArray(value) ? value : []) : []);
  input.value = multi ? [...selected].join(',') : (value || '');
  wrap.getValues = () => [...selected];

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `w-full flex items-center justify-between gap-2 border rounded text-left transition ${surfaceCls} ${btnCls}`.trim();
  const labelOf = v => (options.find(o => o.value === v) || {}).label;
  const render = () => {
    let l = '';
    if (multi) {
      if (selected.size === 1) l = labelOf([...selected][0]) || '';
      else if (selected.size > 1) {
        const preview = [...selected].slice(0, 2).map(labelOf).filter(Boolean).join(', ');
        l = `${selected.size} gewählt${preview ? ` (${preview}${selected.size > 2 ? ', …' : ''})` : ''}`;
      }
    } else {
      l = labelOf(input.value) || '';
    }
    btn.innerHTML = `<span class="truncate ${l ? '' : 'text-zinc-500'}">${esc(l || placeholder)}</span>
      <svg class="w-3.5 h-3.5 shrink-0 text-zinc-400" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8l5 5 5-5"/></svg>`;
  };
  render();
  wrap.append(input, btn);

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (openPicker && openPicker.btn === btn) { closePicker(); return; }
    closePicker();
    let dirty = false;
    const facetDefs = Array.isArray(filters) ? filters : DEFAULT_FACETS;
    const facetControls = [];
    for (const def of facetDefs) {
      const map = new Map();
      for (const o of options) {
        const entry = o.facets?.[def.key];
        if (!entry || entry.value == null || entry.value === '') continue;
        const v = String(entry.value);
        const prev = map.get(v);
        if (prev) prev.count += 1;
        else map.set(v, { value: v, label: String(entry.label ?? v), count: 1 });
      }
      if (map.size <= 1) continue;
      const items = [...map.values()].sort((a, b) => {
        if (a.value === '__none__') return 1;
        if (b.value === '__none__') return -1;
        if (def.sort === 'desc') return b.value.localeCompare(a.value, 'de');
        return a.label.localeCompare(b.label, 'de');
      });
      facetControls.push({ ...def, items });
    }
    const activeFacets = {};
    const hasGroups = options.some(o => o.group);
    const compact = !hasGroups && !facetControls.length && options.length <= 8;
    const widthCls = compact ? 'max-w-md' : (options.length <= 24 && !hasGroups && !facetControls.length ? 'max-w-2xl' : 'max-w-5xl');
    const gridCls = compact
      ? 'grid-cols-2 gap-2'
      : (options.length <= 24 && !hasGroups && !facetControls.length ? 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-1.5' : 'grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-1.5');
    const filterBarHtml = facetControls.length ? `<div data-filters class="flex flex-wrap items-center gap-1.5 px-2.5 pb-2.5 sm:px-3 border-b border-zinc-800 bg-zinc-900/60">
      ${facetControls.map(fc => `<select data-facet="${esc(fc.key)}" aria-label="${esc(fc.allLabel)}" class="bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1.5 text-xs text-zinc-200 max-w-full sm:max-w-[14rem]">
        <option value="">${esc(fc.allLabel)}</option>
        ${fc.items.map(it => `<option value="${esc(it.value)}">${esc(it.label)} (${it.count})</option>`).join('')}
      </select>`).join('')}
      <button type="button" data-reset class="hidden px-2 py-1.5 text-xs rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Zurücksetzen</button>
      <span data-count class="ml-auto text-[11px] text-zinc-400 tabular-nums"></span>
    </div>` : '';
    // Overlay: Größe und Spaltenanzahl passen sich der Anzahl an Optionen an
    const panel = document.createElement('div');
    panel.className = 'fixed inset-0 z-[70] bg-black/70 backdrop-blur-sm flex items-center justify-center p-2 sm:p-6';
    panel.innerHTML = `<div class="bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl w-full ${widthCls} flex flex-col overflow-hidden" style="max-height:96vh;max-height:96dvh">
        <div class="flex flex-wrap items-center gap-2 p-2.5 sm:p-3 ${facetControls.length ? 'pb-2 sm:pb-2' : 'border-b border-zinc-800'}">
          ${compact
            ? `<span class="flex-1 min-w-0 text-xs font-semibold text-zinc-200 truncate px-1">${esc(placeholder)}</span>`
            : `<input type="text" placeholder="Suchen…" class="flex-1 min-w-[10rem] bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-sm text-white placeholder-zinc-500">`
          }
          ${multi ? `<button type="button" data-select-all class="shrink-0 px-2.5 py-1.5 text-xs rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700">${compact ? 'Alle' : 'Alle Treffer'}</button>
          <button type="button" data-clear class="shrink-0 px-2.5 py-1.5 text-xs rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Leeren</button>` : ''}
          <button type="button" data-close class="shrink-0 px-3 py-1.5 text-xs sm:text-sm rounded-lg ${multi ? 'stash-brand-grad font-semibold transition hover:opacity-90' : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-300'}">${multi ? 'Fertig' : 'Schließen'}</button>
        </div>
        ${filterBarHtml}
        <div data-list class="overflow-y-auto overscroll-contain p-2.5 sm:p-3 grid ${gridCls} content-start"></div>
      </div>`;
    const search = panel.querySelector('input'), list = panel.querySelector('[data-list]');
    const resetBtn = panel.querySelector('[data-reset]'), countEl = panel.querySelector('[data-count]');
    const totalFacetItems = facetControls.length ? options.filter(o => o.facets).length : 0;
    const syncFacetSelectStyles = () => {
      panel.querySelectorAll('[data-facet]').forEach(sel => {
        const active = Boolean(sel.value);
        sel.classList.toggle('border-emerald-700', active);
        sel.classList.toggle('text-emerald-200', active);
        sel.classList.toggle('border-zinc-800', !active);
        sel.classList.toggle('text-zinc-200', !active);
      });
    };
    const getQuery = () => (search ? search.value : '');
    let visibleItems = [];
    const fill = (q = '') => {
      const f = q.trim().toLowerCase();
      const hasFacet = Object.values(activeFacets).some(Boolean);
      visibleItems = options.filter(o => {
        if (f && !`${o.label} ${o.sub || ''} ${o.search || ''}`.toLowerCase().includes(f)) return false;
        if (!o.facets) return !hasFacet;
        for (const [k, v] of Object.entries(activeFacets)) {
          if (v && o.facets[k]?.value !== v) return false;
        }
        return true;
      });
      if (countEl) {
        const visibleFacetItems = visibleItems.filter(o => o.facets).length;
        countEl.textContent = (f || hasFacet) ? `${visibleFacetItems} / ${totalFacetItems}` : `${totalFacetItems} Aufträge`;
      }
      if (resetBtn) resetBtn.classList.toggle('hidden', !f && !hasFacet);
      if (!visibleItems.length) { list.innerHTML = '<div class="col-span-full px-3 py-2 text-xs text-zinc-500">Keine Treffer</div>'; return; }
      const renderBtn = o => {
        const active = multi ? selected.has(o.value) : o.value === input.value;
        const tip = o.sub ? `${o.label} (${o.sub})` : o.label;
        const check = multi
          ? `<span class="shrink-0 w-3.5 h-3.5 rounded border flex items-center justify-center text-[10px] leading-none ${active ? 'bg-emerald-600 border-emerald-500 text-white' : 'border-zinc-700 bg-zinc-900 text-transparent'}">✓</span>`
          : '';
        return `<button type="button" data-v="${esc(o.value)}" title="${esc(tip)}" class="flex items-center gap-2 text-left px-2.5 py-2 text-xs rounded-lg border transition ${active ? 'bg-emerald-900/50 border-emerald-600 text-white' : 'bg-zinc-950 border-zinc-800 text-zinc-200 hover:bg-zinc-800/80'}">${check}<span class="min-w-0 flex-1"><span class="block truncate">${esc(o.label)}</span>${o.sub ? `<span class="block truncate text-[10px] mt-0.5 ${active ? 'text-emerald-200/80' : 'text-zinc-400'}">${esc(o.sub)}</span>` : ''}</span></button>`;
      };
      if (!visibleItems.some(o => o.group)) { list.innerHTML = visibleItems.map(renderBtn).join(''); return; }
      const groups = new Map();
      const ungrouped = [];
      for (const o of visibleItems) {
        if (!o.group) ungrouped.push(o);
        else (groups.get(o.group) || groups.set(o.group, []).get(o.group)).push(o);
      }
      const chunks = ungrouped.map(renderBtn);
      for (const [g, items] of groups) {
        chunks.push(`<div class="col-span-full text-[11px] font-semibold uppercase tracking-wider text-sky-300/90 mt-2 first:mt-0 pb-1 border-b border-zinc-800">${esc(g)} (${items.length})</div>`);
        chunks.push(...items.map(renderBtn));
      }
      list.innerHTML = chunks.join('');
    };
    fill();
    if (search) search.addEventListener('input', () => fill(search.value));
    panel.querySelectorAll('[data-facet]').forEach(sel => {
      sel.addEventListener('change', () => {
        const key = sel.dataset.facet;
        activeFacets[key] = sel.value;
        if (key === 'year' && sel.value && activeFacets.month) {
          const m = activeFacets.month;
          const compatible = sel.value === '__none__' ? m === '__none__' : m.startsWith(`${sel.value}-`);
          if (!compatible) {
            activeFacets.month = '';
            const mSel = panel.querySelector('[data-facet="month"]');
            if (mSel) mSel.value = '';
          }
        } else if (key === 'month' && sel.value && activeFacets.year) {
          const y = activeFacets.year;
          const compatible = sel.value === '__none__' ? y === '__none__' : sel.value.startsWith(`${y}-`);
          if (!compatible) {
            activeFacets.year = '';
            const ySel = panel.querySelector('[data-facet="year"]');
            if (ySel) ySel.value = '';
          }
        }
        syncFacetSelectStyles();
        fill(getQuery());
      });
    });
    resetBtn?.addEventListener('click', () => {
      if (search) search.value = '';
      for (const k of Object.keys(activeFacets)) activeFacets[k] = '';
      panel.querySelectorAll('[data-facet]').forEach(sel => { sel.value = ''; });
      syncFacetSelectStyles();
      fill('');
    });
    const finishMulti = () => {
      if (multi && dirty) {
        input.value = [...selected].join(',');
        render();
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
      panel.remove();
    };
    panel.addEventListener('click', ev => {
      ev.stopPropagation();
      if (ev.target === panel || ev.target.closest('[data-close]')) { closePicker(); return; }
      if (multi && ev.target.closest('[data-select-all]')) {
        visibleItems.forEach(o => { if (o.value) selected.add(o.value); });
        dirty = true; fill(getQuery()); render(); return;
      }
      if (multi && ev.target.closest('[data-clear]')) {
        selected.clear(); dirty = true; fill(getQuery()); render(); return;
      }
      const b = ev.target.closest('[data-v]');
      if (!b) return;
      if (multi) {
        const v = b.dataset.v;
        if (selected.has(v)) selected.delete(v); else selected.add(v);
        dirty = true; fill(getQuery()); render(); return;
      }
      input.value = b.dataset.v; render();
      input.dispatchEvent(new Event('change', { bubbles: true }));
      closePicker();
    });
    document.body.appendChild(panel);
    if (search && window.matchMedia('(hover: hover)').matches) search.focus();
    openPicker = { btn, close: multi ? finishMulti : () => panel.remove() };
  });
  return wrap;
}
