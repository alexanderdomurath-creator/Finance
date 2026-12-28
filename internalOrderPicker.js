// internalOrderPicker.js – Wiederverwendbare, durchsuchbare & filterbare Innenauftrag-Combobox
// (Vanilla JS + Tailwind Dark, zero-build). Pflegt intern ein verstecktes <input type="hidden">
// mit dem gewählten Wert (internal_order_id), sodass bestehende Speicherlogik unverändert funktioniert.

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}[c]));

let activePickerClose = null;
export function closeInternalOrderPicker() {
  if (typeof activePickerClose === 'function') {
    const fn = activePickerClose;
    activePickerClose = null;
    fn();
  }
}

export function isOrderClosed(order) {
  return String(order?.status || '').toUpperCase() === 'CLOSED';
}

export function extractOrderYear(order) {
  if (!order) return '';
  const py = Number(order.period_year);
  if (Number.isInteger(py) && py >= 2000 && py <= 2099) return String(py);

  for (const field of [order.valid_from, order.valid_to]) {
    const m = String(field || '').match(/^(\d{4})-/);
    if (m) return m[1];
  }

  const hay = `${order.name || ''} ${order.code || ''}`;
  const m = hay.match(/\b(20\d{2})\b/);
  return m ? m[1] : '';
}

export function collectOrderYears(costObjects) {
  const years = new Set();
  for (const c of (costObjects || [])) {
    if (!c || c.type !== 'INTERNAL_ORDER') continue;
    const y = extractOrderYear(c);
    if (y) years.add(y);
  }
  return [...years].sort((a, b) => Number(b) - Number(a));
}

export function filterAndSortInternalOrders(costObjects, {
  query = '',
  status = 'all',
  year = 'all',
  ccId = ''
} = {}) {
  const all = costObjects || [];
  const ccById = new Map(
    all.filter(c => c && c.type === 'COST_CENTER').map(c => [String(c.id), c])
  );
  const tokens = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const wantYear = year && year !== 'all' ? String(year) : '';
  const wantStatus = status || 'all';
  const ccKey = ccId ? String(ccId) : '';

  const entries = [];
  for (const order of all) {
    if (!order || order.type !== 'INTERNAL_ORDER') continue;
    const closed = isOrderClosed(order);
    if (wantStatus === 'open' && closed) continue;
    if (wantStatus === 'closed' && !closed) continue;

    const orderYear = extractOrderYear(order);
    if (wantYear && orderYear !== wantYear) continue;

    const parent = order.parent_cost_object_id ? ccById.get(String(order.parent_cost_object_id)) : null;
    if (tokens.length > 0) {
      const hay = [
        order.code || '',
        order.name || '',
        orderYear,
        parent?.code || '',
        parent?.name || '',
        closed ? 'abgeschlossen closed' : 'offen aktiv active'
      ].join(' ').toLowerCase();
      if (!tokens.every(t => hay.includes(t))) continue;
    }

    const matchesCc = Boolean(ccKey && order.parent_cost_object_id && String(order.parent_cost_object_id) === ccKey);
    entries.push({
      order,
      id: String(order.id),
      code: String(order.code || ''),
      name: String(order.name || ''),
      year: orderYear,
      closed,
      matchesCc,
      parentCode: parent?.code || ''
    });
  }

  entries.sort((a, b) => {
    if (a.closed !== b.closed) return a.closed ? 1 : -1;
    if (ccKey && a.matchesCc !== b.matchesCc) return a.matchesCc ? -1 : 1;
    const ya = Number(a.year) || 0;
    const yb = Number(b.year) || 0;
    if (ya !== yb) return yb - ya;
    return String(a.code || a.name).localeCompare(String(b.code || b.name), 'de', { numeric: true });
  });

  return entries;
}

export function initInternalOrderPicker(container, {
  id = '',
  name = '',
  costObjects = [],
  value = '',
  ccId = '',
  emptyLabel = 'Kein Innenauftrag',
  defaultStatus = 'all',
  onChange = null
} = {}) {
  if (!container) return null;

  let allObjects = Array.isArray(costObjects) ? [...costObjects] : [];
  let selectedId = value ? String(value) : '';
  let currentCcId = ccId ? String(ccId) : '';
  let statusFilter = defaultStatus;
  let yearFilter = 'all';
  let queryText = '';
  let isOpen = false;
  let activeIdx = -1;
  let panelEl = null;
  let triggerCleanup = [];

  container.innerHTML = '';
  const root = document.createElement('div');
  root.className = 'relative flex items-center gap-1';

  const hidden = document.createElement('input');
  hidden.type = 'hidden';
  if (id) hidden.id = id;
  if (name) hidden.name = name;
  hidden.value = selectedId;

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'w-full min-w-0 flex items-center justify-between gap-1.5 bg-zinc-950 border border-zinc-800 hover:border-zinc-700 focus:outline-none focus:border-emerald-500/70 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 text-left transition min-h-[34px]';
  trigger.setAttribute('role', 'combobox');
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.title = emptyLabel;
  clearBtn.setAttribute('aria-label', emptyLabel);
  clearBtn.className = 'hidden shrink-0 w-7 h-[34px] rounded-lg border border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-100 hover:border-zinc-600 flex items-center justify-center text-sm leading-none transition';
  clearBtn.textContent = '×';

  root.append(hidden, trigger, clearBtn);
  container.appendChild(root);

  const findOrderById = (oid) => allObjects.find(c => c && c.type === 'INTERNAL_ORDER' && String(c.id) === String(oid)) || null;

  const renderTrigger = () => {
    const order = selectedId ? findOrderById(selectedId) : null;
    if (!order) {
      trigger.innerHTML = `
        <span class="truncate text-zinc-400">${esc(emptyLabel)}</span>
        <svg class="w-3.5 h-3.5 shrink-0 text-zinc-500" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8l5 5 5-5"/></svg>`;
      clearBtn.classList.add('hidden');
      return;
    }
    const closed = isOrderClosed(order);
    const codeHtml = order.code ? `<span class="font-mono ${closed ? 'text-zinc-500' : 'text-emerald-300/90'} shrink-0">${esc(order.code)}</span>` : '';
    const dotHtml = order.code && order.name ? `<span class="text-zinc-600 shrink-0">·</span>` : '';
    const badgeHtml = closed ? `<span class="shrink-0 text-[9px] uppercase tracking-wide px-1 py-0.5 rounded bg-zinc-800 text-zinc-400">Closed</span>` : '';
    trigger.innerHTML = `
      <span class="flex items-center gap-1 min-w-0 flex-1 ${closed ? 'text-zinc-400' : 'text-zinc-100'}">
        ${codeHtml}${dotHtml}<span class="truncate">${esc(order.name || '')}</span>${badgeHtml}
      </span>
      <svg class="w-3.5 h-3.5 shrink-0 text-zinc-500" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8l5 5 5-5"/></svg>`;
    clearBtn.classList.remove('hidden');
  };

  const emitChange = (order) => {
    hidden.dispatchEvent(new Event('change', { bubbles: true }));
    if (typeof onChange === 'function') onChange(selectedId, order || null);
  };

  const applySelection = (newId, { silent = false, closeAfter = true } = {}) => {
    selectedId = newId ? String(newId) : '';
    hidden.value = selectedId;
    renderTrigger();
    if (closeAfter) close();
    if (!silent) emitChange(selectedId ? findOrderById(selectedId) : null);
  };

  const isMobileViewport = () => window.innerWidth < 640;

  const positionPopover = () => {
    if (!panelEl || isMobileViewport()) return;
    const card = panelEl.querySelector('[data-iop-card]');
    if (!card) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const desiredW = Math.min(Math.max(rect.width + 80, 320), vw - 16);
    let left = rect.left;
    if (left + desiredW > vw - 8) left = Math.max(8, vw - desiredW - 8);
    if (left < 8) left = 8;

    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUp = spaceBelow < 260 && spaceAbove > spaceBelow;
    const maxH = Math.max(180, Math.min(380, openUp ? spaceAbove : spaceBelow));

    card.style.position = 'fixed';
    card.style.left = `${Math.round(left)}px`;
    card.style.width = `${Math.round(desiredW)}px`;
    card.style.maxHeight = `${Math.round(maxH)}px`;
    if (openUp) {
      card.style.top = 'auto';
      card.style.bottom = `${Math.round(vh - rect.top + 6)}px`;
    } else {
      card.style.bottom = 'auto';
      card.style.top = `${Math.round(rect.bottom + 6)}px`;
    }
  };

  const adjustMobileViewport = () => {
    if (!panelEl || !isMobileViewport()) return;
    const card = panelEl.querySelector('[data-iop-card]');
    if (!card) return;
    const vv = window.visualViewport;
    if (vv) {
      const kbOffset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      panelEl.style.paddingBottom = `${Math.round(kbOffset)}px`;
      card.style.maxHeight = `${Math.round(Math.min(vv.height * 0.82, window.innerHeight * 0.82))}px`;
    } else {
      panelEl.style.paddingBottom = '0px';
      card.style.maxHeight = '75dvh';
    }
  };

  const close = () => {
    if (!isOpen) return;
    isOpen = false;
    activeIdx = -1;
    trigger.setAttribute('aria-expanded', 'false');
    triggerCleanup.forEach(fn => fn());
    triggerCleanup = [];
    if (panelEl) {
      panelEl.remove();
      panelEl = null;
    }
    if (activePickerClose === close) activePickerClose = null;
  };

  const open = () => {
    if (isOpen) { close(); return; }
    closeInternalOrderPicker();
    isOpen = true;
    activeIdx = -1;
    trigger.setAttribute('aria-expanded', 'true');
    activePickerClose = close;

    const mobile = isMobileViewport();
    const years = collectOrderYears(allObjects);
    if (yearFilter !== 'all' && !years.includes(yearFilter)) yearFilter = 'all';

    panelEl = document.createElement('div');
    panelEl.setAttribute('data-iop-overlay', '');
    panelEl.className = mobile
      ? 'fixed inset-0 z-[70] bg-black/70 backdrop-blur-[2px] flex items-end justify-center'
      : 'fixed inset-0 z-[70]';

    const cardCls = mobile
      ? 'w-full bg-zinc-900 border-t border-zinc-700 rounded-t-2xl shadow-2xl flex flex-col overflow-hidden pb-[env(safe-area-inset-bottom)]'
      : 'bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl flex flex-col overflow-hidden';

    const chipBtn = (type, val, label, active) => {
      const cls = active
        ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-200'
        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700';
      return `<button type="button" data-iop-${type}="${esc(val)}" class="shrink-0 px-2 py-1 text-[11px] rounded-full border transition ${cls}">${esc(label)}</button>`;
    };

    const statusChipsHtml = [
      { v: 'all', l: 'Alle' },
      { v: 'open', l: 'Offen/Aktiv' },
      { v: 'closed', l: 'Abgeschlossen' }
    ].map(s => chipBtn('status', s.v, s.l, statusFilter === s.v)).join('');

    const yearChipsHtml = years.length
      ? `<div class="flex items-center gap-1 overflow-x-auto no-scrollbar pb-0.5" data-iop-years>
           ${chipBtn('year', 'all', 'Alle Jahre', yearFilter === 'all')}
           ${years.map(y => chipBtn('year', y, y, yearFilter === y)).join('')}
         </div>`
      : '';

    panelEl.innerHTML = `
      <div data-iop-card class="${cardCls}">
        <div class="p-2.5 border-b border-zinc-800 space-y-2 shrink-0">
          ${mobile ? `<div class="flex items-center justify-between gap-2 pb-0.5">
            <span class="text-xs font-semibold text-zinc-200">Innenauftrag wählen</span>
            <button type="button" data-iop-close aria-label="Schließen" class="w-7 h-7 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 flex items-center justify-center text-sm">✕</button>
          </div>` : ''}
          <div class="relative flex items-center">
            <svg class="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 pointer-events-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
            <input type="search" data-iop-search value="${esc(queryText)}" placeholder="Suche Nr., Name, Jahr (z. B. deichmann 2026)…" autocomplete="off"
              class="w-full bg-zinc-950 border border-zinc-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/70">
          </div>
          <div class="flex items-center gap-1 overflow-x-auto no-scrollbar" data-iop-statuses>
            ${statusChipsHtml}
          </div>
          ${yearChipsHtml}
        </div>
        <div data-iop-list role="listbox" class="flex-1 overflow-y-auto overscroll-contain p-1.5 space-y-0.5"></div>
      </div>`;

    document.body.appendChild(panelEl);

    const searchInput = panelEl.querySelector('[data-iop-search]');
    const listEl = panelEl.querySelector('[data-iop-list]');

    const getOptionButtons = () => [...listEl.querySelectorAll('[data-iop-opt]')];

    const highlightActive = () => {
      const btns = getOptionButtons();
      btns.forEach((b, i) => {
        const active = i === activeIdx;
        b.classList.toggle('bg-zinc-800', active);
        b.classList.toggle('ring-1', active);
        b.classList.toggle('ring-emerald-500/50', active);
        if (active) b.scrollIntoView({ block: 'nearest' });
      });
    };

    const syncChips = () => {
      panelEl.querySelectorAll('[data-iop-status]').forEach(btn => {
        const active = btn.dataset.iopStatus === statusFilter;
        btn.className = `shrink-0 px-2 py-1 text-[11px] rounded-full border transition ${
          active
            ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-200'
            : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
        }`;
      });
      panelEl.querySelectorAll('[data-iop-year]').forEach(btn => {
        const active = btn.dataset.iopYear === yearFilter;
        btn.className = `shrink-0 px-2 py-1 text-[11px] rounded-full border transition ${
          active
            ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-200'
            : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
        }`;
      });
    };

    const renderOptionRow = (entry) => {
      const isSelected = entry.id === selectedId;
      const dimCls = entry.closed ? 'opacity-65 hover:opacity-100' : '';
      const selCls = isSelected ? 'bg-emerald-500/15 text-emerald-100' : 'text-zinc-100 hover:bg-zinc-800/80';
      const badgeHtml = entry.closed
        ? `<span class="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/70 text-zinc-400">Abgeschlossen</span>`
        : '';
      const checkHtml = isSelected
        ? `<svg class="w-3.5 h-3.5 text-emerald-400 shrink-0" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10.5l4 4 8-9"/></svg>`
        : '';
      const yearSub = entry.year && !entry.name.includes(entry.year) ? `<span class="text-[10px] text-zinc-500 shrink-0">${esc(entry.year)}</span>` : '';
      return `<button type="button" role="option" aria-selected="${isSelected}" data-iop-opt="${esc(entry.id)}"
        class="w-full flex items-center justify-between gap-2 px-2.5 py-2 sm:py-1.5 rounded-lg text-left text-xs transition ${selCls} ${dimCls}">
        <span class="flex items-center gap-1.5 min-w-0 flex-1">
          ${entry.code ? `<span class="font-mono shrink-0 ${entry.closed ? 'text-zinc-500' : 'text-emerald-300/90'}">${esc(entry.code)}</span>` : ''}
          <span class="truncate">${esc(entry.name || entry.code)}</span>
          ${yearSub}
        </span>
        <span class="flex items-center gap-1.5 shrink-0">${badgeHtml}${checkHtml}</span>
      </button>`;
    };

    const renderList = () => {
      const entries = filterAndSortInternalOrders(allObjects, {
        query: queryText,
        status: statusFilter,
        year: yearFilter,
        ccId: currentCcId
      });

      const noneSelected = !selectedId;
      let html = `<button type="button" role="option" aria-selected="${noneSelected}" data-iop-opt=""
        class="w-full flex items-center justify-between gap-2 px-2.5 py-2 sm:py-1.5 rounded-lg text-left text-xs transition ${
          noneSelected ? 'bg-emerald-500/15 text-emerald-100' : 'text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-100'
        }">
        <span>${esc(emptyLabel)}</span>
        ${noneSelected ? `<svg class="w-3.5 h-3.5 text-emerald-400 shrink-0" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10.5l4 4 8-9"/></svg>` : ''}
      </button>`;

      if (!entries.length) {
        html += `<div class="px-2.5 py-5 text-center space-y-2">
          <div class="text-xs text-zinc-500">Keine passenden Innenaufträge.</div>
          <button type="button" data-iop-reset class="text-[11px] px-2.5 py-1 rounded-lg border border-zinc-700 text-zinc-300 hover:bg-zinc-800 transition">Filter zurücksetzen</button>
        </div>`;
      } else {
        const matched = currentCcId ? entries.filter(e => e.matchesCc) : [];
        const others = currentCcId ? entries.filter(e => !e.matchesCc) : entries;
        if (matched.length && others.length) {
          html += `<div class="px-2 pt-2 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-500">Passend zur Kostenstelle</div>`;
          html += matched.map(renderOptionRow).join('');
          html += `<div class="px-2 pt-2.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-500">Weitere Innenaufträge</div>`;
          html += others.map(renderOptionRow).join('');
        } else {
          html += entries.map(renderOptionRow).join('');
        }
      }

      listEl.innerHTML = html;
      activeIdx = -1;
      if (mobile) adjustMobileViewport();
      else positionPopover();
    };

    renderList();
    if (mobile) adjustMobileViewport();
    else positionPopover();

    const onSearchInput = () => {
      queryText = searchInput.value || '';
      renderList();
    };
    searchInput.addEventListener('input', onSearchInput);

    const onOverlayClick = (ev) => {
      ev.stopPropagation();
      if (ev.target === panelEl || ev.target.closest('[data-iop-close]')) {
        close();
        return;
      }
      const statusBtn = ev.target.closest('[data-iop-status]');
      if (statusBtn) {
        statusFilter = statusBtn.dataset.iopStatus || 'all';
        syncChips();
        renderList();
        return;
      }
      const yearBtn = ev.target.closest('[data-iop-year]');
      if (yearBtn) {
        yearFilter = yearBtn.dataset.iopYear || 'all';
        syncChips();
        renderList();
        return;
      }
      if (ev.target.closest('[data-iop-reset]')) {
        queryText = '';
        statusFilter = 'all';
        yearFilter = 'all';
        searchInput.value = '';
        syncChips();
        renderList();
        searchInput.focus();
        return;
      }
      const optBtn = ev.target.closest('[data-iop-opt]');
      if (optBtn) {
        applySelection(optBtn.dataset.iopOpt || '');
      }
    };
    panelEl.addEventListener('click', onOverlayClick);

    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        close();
        trigger.focus();
        return;
      }
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        const btns = getOptionButtons();
        if (!btns.length) return;
        if (ev.key === 'ArrowDown') activeIdx = activeIdx < btns.length - 1 ? activeIdx + 1 : 0;
        else activeIdx = activeIdx > 0 ? activeIdx - 1 : btns.length - 1;
        highlightActive();
        return;
      }
      if (ev.key === 'Enter') {
        const tag = String(ev.target?.tagName || '').toLowerCase();
        if (tag === 'button' && ev.target.dataset?.iopOpt === undefined) return;
        const btns = getOptionButtons();
        let target = activeIdx >= 0 ? btns[activeIdx] : null;
        if (!target && ev.target === searchInput) {
          const orderBtns = btns.filter(b => b.dataset.iopOpt);
          if (orderBtns.length === 1) target = orderBtns[0];
        }
        if (target) {
          ev.preventDefault();
          ev.stopPropagation();
          applySelection(target.dataset.iopOpt || '');
        }
      }
    };
    panelEl.addEventListener('keydown', onKeyDown);

    const onReposition = () => {
      if (mobile) adjustMobileViewport();
      else positionPopover();
    };
    window.addEventListener('resize', onReposition);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', onReposition);
      window.visualViewport.addEventListener('scroll', onReposition);
    }
    triggerCleanup.push(() => {
      window.removeEventListener('resize', onReposition);
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', onReposition);
        window.visualViewport.removeEventListener('scroll', onReposition);
      }
    });

    if (window.matchMedia?.('(hover: hover)').matches) {
      setTimeout(() => searchInput?.focus(), 0);
    }
  };

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    open();
  });
  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  });
  clearBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    applySelection('', { closeAfter: true });
  });

  renderTrigger();

  return {
    hiddenInput: hidden,
    getValue: () => selectedId,
    setValue: (nextId, opts = {}) => applySelection(nextId, { silent: Boolean(opts.silent), closeAfter: false }),
    setOptions: (nextObjects) => {
      allObjects = Array.isArray(nextObjects) ? [...nextObjects] : [];
      renderTrigger();
    },
    setCostCenter: (nextCcId) => {
      currentCcId = nextCcId ? String(nextCcId) : '';
    },
    open,
    close,
    destroy: () => {
      close();
      container.innerHTML = '';
    }
  };
}
