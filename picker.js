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

const RANGE_RE = /^(\d+)\s*(?:-|\u2013|\u2014|\.\.)\s*(\d+)$/;
const PREFIX_RE = /^(\d+)\*$/;
const EXACT_RE = /^\d+$/;

function optionCode(o) {
  const v = String(o?.value ?? '').trim();
  if (EXACT_RE.test(v)) return v;
  const m = String(o?.label ?? '').trim().match(/^(\d+)\b/);
  return m ? m[1] : '';
}

export function parsePickerQuery(raw = '') {
  const parts = String(raw ?? '').split(/[,;]+/).map(s => s.trim()).filter(Boolean);
  const structured = [];
  const text = [];
  for (const part of parts) {
    let m;
    if ((m = part.match(RANGE_RE))) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      structured.push({ type: 'range', min: Math.min(a, b), max: Math.max(a, b) });
    } else if ((m = part.match(PREFIX_RE))) {
      structured.push({ type: 'prefix', prefix: m[1] });
    } else if (EXACT_RE.test(part)) {
      structured.push({ type: 'exact', code: part });
    } else {
      text.push(part.toLowerCase());
    }
  }
  return { structured, text, isEmpty: !structured.length && !text.length };
}

export function matchesPickerOption(parsed, o) {
  if (!parsed || parsed.isEmpty) return true;
  if (parsed.structured.length) {
    const code = optionCode(o);
    if (!code) return false;
    const ok = parsed.structured.some(t => {
      if (t.type === 'range') {
        const n = Number(code);
        return n >= t.min && n <= t.max;
      }
      if (t.type === 'prefix') return code.startsWith(t.prefix);
      if (t.type === 'exact') return code === t.code;
      return false;
    });
    if (!ok) return false;
  }
  if (parsed.text.length) {
    const haystack = `${o?.value ?? ''} ${o?.label ?? ''} ${o?.sub ?? ''} ${o?.search ?? ''}`.toLowerCase();
    if (!parsed.text.every(t => haystack.includes(t))) return false;
  }
  return true;
}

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
  filters = null,
  initialFacets = null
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
  btn.className = `w-full min-h-[44px] sm:min-h-[38px] flex items-center justify-between gap-2 border rounded text-left transition ${surfaceCls} ${btnCls}`.trim();
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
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
    const displayText = l || placeholder;
    btn.title = displayText;
    btn.innerHTML = `<span class="min-w-0 truncate whitespace-nowrap ${l ? '' : 'text-zinc-500'}">${esc(displayText)}</span>
      <svg class="w-3.5 h-3.5 shrink-0 text-zinc-400" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8l5 5 5-5"/></svg>`;
  };
  render();
  input.addEventListener('change', () => {
    if (!multi) render();
  });
  wrap.append(input, btn);

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (openPicker && openPicker.btn === btn) { closePicker(); return; }
    closePicker();
    let dirty = false;
    const facetDefs = Array.isArray(filters) ? filters : DEFAULT_FACETS;
    const closedItems = options.filter(o => o.disabled && o.facets?.status?.value === 'CLOSED');
    const hasClosedToggle = closedItems.length > 0;
    let showClosed = false;
    const isHiddenClosed = o => !showClosed && o.disabled && o.facets?.status?.value === 'CLOSED';
    const facetControls = [];
    for (const def of facetDefs) {
      const map = new Map();
      for (const o of options) {
        if (isHiddenClosed(o)) continue;
        const entry = o.facets?.[def.key];
        if (!entry || entry.value == null || entry.value === '') continue;
        const v = String(entry.value);
        const prev = map.get(v);
        if (prev) prev.count += 1;
        else map.set(v, { value: v, label: String(entry.label ?? v), count: 1 });
      }
      const hasInitial = Boolean(initialFacets && initialFacets[def.key] && map.has(String(initialFacets[def.key])));
      if (map.size <= 1 && !hasInitial) continue;
      const items = [...map.values()].sort((a, b) => {
        if (a.value === '__none__') return 1;
        if (b.value === '__none__') return -1;
        if (def.sort === 'desc') return b.value.localeCompare(a.value, 'de');
        return a.label.localeCompare(b.label, 'de');
      });
      facetControls.push({ ...def, items });
    }
    const activeFacets = {};
    if (initialFacets) {
      for (const fc of facetControls) {
        const initVal = String(initialFacets[fc.key] || '');
        if (initVal && fc.items.some(it => it.value === initVal)) {
          activeFacets[fc.key] = initVal;
        }
      }
    }
    const hasGroups = options.some(o => o.group);
    const hasFilterBar = facetControls.length > 0 || hasClosedToggle;
    const compact = !hasGroups && !hasFilterBar && options.length <= 8;
    const widthCls = compact ? 'max-w-md' : (options.length <= 24 && !hasGroups && !hasFilterBar ? 'max-w-2xl' : 'max-w-5xl');
    const gridCls = compact
      ? 'grid-cols-2 gap-2'
      : (options.length <= 24 && !hasGroups && !hasFilterBar ? 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-1.5' : 'grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-1.5');
    const filterBarHtml = hasFilterBar ? `<div data-filters class="flex flex-wrap items-center gap-1.5 px-2.5 pb-2.5 sm:px-3 border-b border-zinc-800 bg-zinc-900/60">
      ${facetControls.map(fc => `<select data-facet="${esc(fc.key)}" aria-label="${esc(fc.allLabel)}" class="bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1.5 text-xs text-zinc-200 max-w-full sm:max-w-[14rem]">
        <option value="">${esc(fc.allLabel)}</option>
        ${fc.items.map(it => `<option value="${esc(it.value)}" ${activeFacets[fc.key] === it.value ? 'selected' : ''}>${esc(it.label)} (${it.count})</option>`).join('')}
      </select>`).join('')}
      ${hasClosedToggle ? `<label class="inline-flex items-center gap-1.5 px-2 py-1.5 rounded-lg border border-zinc-800 bg-zinc-950 text-xs text-zinc-300 cursor-pointer select-none hover:border-zinc-600 transition">
        <input type="checkbox" data-toggle-closed class="rounded border-zinc-600 bg-zinc-900 text-emerald-500 focus:ring-emerald-600">
        <span>Abgeschlossene (${closedItems.length})</span>
      </label>` : ''}
      <button type="button" data-reset class="hidden px-2 py-1.5 text-xs rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Zurücksetzen</button>
      <span data-count class="ml-auto text-[11px] text-zinc-400 tabular-nums"></span>
    </div>` : '';
    // Overlay: Größe und Spaltenanzahl passen sich der Anzahl an Optionen an
    const panel = document.createElement('div');
    panel.className = 'fixed inset-0 z-[70] bg-black/70 backdrop-blur-sm flex items-center justify-center p-2 sm:p-6';
    panel.innerHTML = `<div class="bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl w-full ${widthCls} flex flex-col overflow-hidden" style="max-height:96vh;max-height:96dvh">
        <div class="flex flex-wrap items-center gap-2 p-2.5 sm:p-3 ${(!compact || hasFilterBar) ? 'pb-2 sm:pb-1.5' : 'border-b border-zinc-800'}">
          ${compact
            ? `<span class="flex-1 min-w-0 text-xs font-semibold text-zinc-200 truncate px-1">${esc(placeholder)}</span>`
            : `<input type="text" placeholder="Suchen…" class="flex-1 min-w-[10rem] bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-sm text-white placeholder-zinc-500">`
          }
          ${multi ? `<button type="button" data-select-all class="shrink-0 px-2.5 py-1.5 text-xs rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700">${compact ? 'Alle' : 'Alle Treffer'}</button>
          <button type="button" data-clear class="shrink-0 px-2.5 py-1.5 text-xs rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Leeren</button>` : ''}
          <button type="button" data-close class="shrink-0 px-3 py-1.5 text-xs sm:text-sm rounded-lg ${multi ? 'stash-brand-grad font-semibold transition hover:opacity-90' : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-300'}">${multi ? 'Fertig' : 'Schließen'}</button>
        </div>
        ${compact ? '' : `<div class="hidden sm:block px-3 pb-2 text-[11px] text-zinc-500 ${hasFilterBar ? '' : 'border-b border-zinc-800'}">Intervalle: 4300-4350, 45*${multi ? ' · Shift+Klick: Bereich' : ''}</div>`}
        ${filterBarHtml}
        <div data-list role="listbox" class="overflow-y-auto overscroll-contain p-2.5 sm:p-3 grid ${gridCls} content-start"></div>
      </div>`;
    const search = panel.querySelector('input[type="text"]'), list = panel.querySelector('[data-list]');
    const closedToggle = panel.querySelector('[data-toggle-closed]');
    const resetBtn = panel.querySelector('[data-reset]'), countEl = panel.querySelector('[data-count]');
    let activeIdx = -1;
    const getEnabledButtons = () => [...list.querySelectorAll('button[data-v]:not([disabled])')];
    const applyActiveHighlight = (idx) => {
      const btns = getEnabledButtons();
      btns.forEach(b => b.classList.remove('ring-2', 'ring-emerald-500/70', 'bg-zinc-800'));
      if (!btns.length) { activeIdx = -1; return; }
      activeIdx = ((idx % btns.length) + btns.length) % btns.length;
      const target = btns[activeIdx];
      target.classList.add('ring-2', 'ring-emerald-500/70', 'bg-zinc-800');
      target.scrollIntoView?.({ block: 'nearest' });
    };
    const getTotalFacetItems = () => hasFilterBar ? options.filter(o => o.facets && !isHiddenClosed(o)).length : 0;
    const syncFacetSelectStyles = () => {
      panel.querySelectorAll('[data-facet]').forEach(sel => {
        const active = Boolean(sel.value);
        sel.classList.toggle('border-emerald-700', active);
        sel.classList.toggle('text-emerald-200', active);
        sel.classList.toggle('border-zinc-800', !active);
        sel.classList.toggle('text-zinc-200', !active);
      });
    };
    syncFacetSelectStyles();
    const getQuery = () => (search ? search.value : '');
    let visibleItems = [];
    let anchorCode = null;
    const fill = (q = '') => {
      const parsed = parsePickerQuery(q);
      const f = !parsed.isEmpty;
      const hasFacet = Object.values(activeFacets).some(Boolean);
      const matchesQuery = o => matchesPickerOption(parsed, o);
      visibleItems = options.filter(o => {
        if (isHiddenClosed(o)) return false;
        if (!matchesQuery(o)) return false;
        if (!o.facets) return !hasFacet || o.value === '';
        for (const [k, v] of Object.entries(activeFacets)) {
          if (v && o.facets[k]?.value !== v) return false;
        }
        return true;
      });
      if (anchorCode != null && !visibleItems.some(o => !o.disabled && o.value === anchorCode)) {
        anchorCode = null;
      }
      const totalFacetItems = getTotalFacetItems();
      if (countEl) {
        const visibleFacetItems = visibleItems.filter(o => o.facets).length;
        const hiddenClosedNote = (!showClosed && closedItems.length) ? ` · +${closedItems.length} abg.` : '';
        countEl.textContent = ((f || hasFacet) ? `${visibleFacetItems} / ${totalFacetItems}` : `${totalFacetItems} Aufträge`) + hiddenClosedNote;
      }
      if (resetBtn) resetBtn.classList.toggle('hidden', !f && !hasFacet && !showClosed);
      const otherFacetMatches = (f && hasFacet)
        ? options.filter(o => o.facets && !isHiddenClosed(o) && matchesQuery(o) && Object.entries(activeFacets).some(([k, v]) => v && o.facets[k]?.value !== v)).length
        : 0;
      const hiddenClosedMatches = (f && !showClosed && closedItems.length)
        ? closedItems.filter(matchesQuery).length
        : 0;
      if (!visibleItems.length) {
        const hints = [];
        if (otherFacetMatches) hints.push(`<button type="button" data-clear-facets class="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-sky-300 border border-zinc-700">${otherFacetMatches} weitere Treffer in allen Filtern anzeigen</button>`);
        if (hiddenClosedMatches) hints.push(`<button type="button" data-show-closed class="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-amber-300 border border-zinc-700">${hiddenClosedMatches} abgeschlossene Treffer anzeigen</button>`);
        list.innerHTML = `<div class="col-span-full px-3 py-3 text-xs text-zinc-500 flex flex-wrap items-center gap-2"><span>Keine Treffer</span>${hints.join('')}</div>`;
        return;
      }
      const renderBtn = o => {
        const active = multi ? selected.has(o.value) : o.value === input.value;
        const isDisabled = Boolean(o.disabled);
        const tip = isDisabled ? (o.disabledReason || `${o.label} – gesperrt, nicht direkt bebuchbar`) : (o.sub ? `${o.label} (${o.sub})` : o.label);
        const check = multi
          ? `<span class="shrink-0 w-3.5 h-3.5 rounded border flex items-center justify-center text-[10px] leading-none ${active ? 'bg-emerald-600 border-emerald-500 text-white' : 'border-zinc-700 bg-zinc-900 text-transparent'}">✓</span>`
          : '';
        const clsState = isDisabled
          ? 'bg-zinc-950/60 border-zinc-800/70 text-zinc-500 cursor-not-allowed opacity-70'
          : (active ? 'bg-emerald-900/50 border-emerald-600 text-white' : 'bg-zinc-950 border-zinc-800 text-zinc-200 hover:bg-zinc-800/80');
        const badgeHtml = o.badge ? `<span class="shrink-0 px-1.5 py-0.5 rounded text-[10px] border border-zinc-700 bg-zinc-900 text-zinc-400">${esc(o.badge)}</span>` : '';
        return `<button type="button" role="option" aria-selected="${active ? 'true' : 'false'}" data-v="${esc(o.value)}" ${isDisabled ? 'disabled aria-disabled="true"' : ''} title="${esc(tip)}" class="min-h-[44px] sm:min-h-[38px] flex items-center gap-2 text-left px-2.5 py-2 text-xs rounded-lg border transition ${clsState}">${check}<span class="min-w-0 flex-1"><span class="block truncate">${esc(o.label)}</span>${o.sub ? `<span class="block truncate text-[10px] mt-0.5 ${isDisabled ? 'text-zinc-600' : (active ? 'text-emerald-200/80' : 'text-zinc-400')}">${esc(o.sub)}</span>` : ''}</span>${badgeHtml}</button>`;
      };
      const hintChunks = [];
      if (otherFacetMatches) hintChunks.push(`<button type="button" data-clear-facets class="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-sky-300 border border-zinc-700 text-[11px]">+${otherFacetMatches} weitere Treffer außerhalb des Filters</button>`);
      if (hiddenClosedMatches) hintChunks.push(`<button type="button" data-show-closed class="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-amber-300 border border-zinc-700 text-[11px]">+${hiddenClosedMatches} abgeschlossene Treffer</button>`);
      const footerHint = hintChunks.length ? `<div class="col-span-full pt-2 mt-1 border-t border-zinc-800/80 flex flex-wrap gap-1.5">${hintChunks.join('')}</div>` : '';
      if (!visibleItems.some(o => o.group)) { list.innerHTML = visibleItems.map(renderBtn).join('') + footerHint; return; }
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
      list.innerHTML = chunks.join('') + footerHint;
    };
    fill();
    if (search) search.addEventListener('input', () => { activeIdx = -1; fill(search.value); });
    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        closePicker();
      } else if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        applyActiveHighlight(activeIdx < 0 ? 0 : activeIdx + 1);
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        applyActiveHighlight(activeIdx <= 0 ? getEnabledButtons().length - 1 : activeIdx - 1);
      } else if (ev.key === 'Enter') {
        const tag = String(ev.target?.tagName || '').toLowerCase();
        if (tag === 'button' && ev.target !== btn && ev.target.dataset?.v === undefined) return;
        const btns = getEnabledButtons();
        const target = activeIdx >= 0 ? btns[activeIdx] : (ev.target === search && btns.length === 1 ? btns[0] : null);
        if (target) {
          ev.preventDefault();
          target.click();
        }
      }
    };
    panel.addEventListener('keydown', onKeyDown);
    closedToggle?.addEventListener('change', () => {
      showClosed = Boolean(closedToggle.checked);
      fill(getQuery());
    });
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
      showClosed = false;
      if (closedToggle) closedToggle.checked = false;
      syncFacetSelectStyles();
      fill('');
    });
    const cleanup = () => {
      panel.removeEventListener('keydown', onKeyDown);
      btn.setAttribute('aria-expanded', 'false');
    };
    const finishMulti = () => {
      if (multi && dirty) {
        input.value = [...selected].join(',');
        render();
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
      cleanup();
      panel.remove();
    };
    list.addEventListener('mousedown', ev => {
      if (multi && ev.shiftKey && ev.target.closest('[data-v]')) ev.preventDefault();
    });
    panel.addEventListener('click', ev => {
      ev.stopPropagation();
      if (ev.target === panel || ev.target.closest('[data-close]')) { closePicker(); return; }
      if (ev.target.closest('[data-clear-facets]')) {
        for (const k of Object.keys(activeFacets)) activeFacets[k] = '';
        panel.querySelectorAll('[data-facet]').forEach(sel => { sel.value = ''; });
        syncFacetSelectStyles();
        fill(getQuery());
        return;
      }
      if (ev.target.closest('[data-show-closed]')) {
        showClosed = true;
        if (closedToggle) closedToggle.checked = true;
        fill(getQuery());
        return;
      }
      if (multi && ev.target.closest('[data-select-all]')) {
        visibleItems.forEach(o => { if (o.value && !o.disabled) selected.add(o.value); });
        dirty = true; fill(getQuery()); render(); return;
      }
      if (multi && ev.target.closest('[data-clear]')) {
        selected.clear(); dirty = true; fill(getQuery()); render(); return;
      }
      const b = ev.target.closest('[data-v]');
      if (!b || b.disabled) return;
      if (multi) {
        const v = b.dataset.v;
        if (ev.shiftKey) ev.preventDefault();
        const btns = getEnabledButtons();
        const anchorIdx = anchorCode != null ? btns.findIndex(el => el.dataset.v === anchorCode) : -1;
        const targetIdx = btns.indexOf(b);
        if (ev.shiftKey && anchorIdx !== -1 && targetIdx !== -1) {
          const start = Math.min(anchorIdx, targetIdx);
          const end = Math.max(anchorIdx, targetIdx);
          const shouldSelect = !selected.has(v);
          for (let i = start; i <= end; i++) {
            const code = btns[i].dataset.v;
            if (!code) continue;
            if (shouldSelect) selected.add(code);
            else selected.delete(code);
          }
        } else {
          if (selected.has(v)) selected.delete(v); else selected.add(v);
          anchorCode = v;
        }
        dirty = true; fill(getQuery()); render(); return;
      }
      input.value = b.dataset.v; render();
      input.dispatchEvent(new Event('change', { bubbles: true }));
      closePicker();
    });
    document.body.appendChild(panel);
    btn.setAttribute('aria-expanded', 'true');
    if (search && window.matchMedia('(hover: hover)').matches) search.focus();
    openPicker = { btn, close: multi ? finishMulti : () => { cleanup(); panel.remove(); } };
  });
  return wrap;
}
