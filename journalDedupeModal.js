// journalDedupeModal.js – Dublettenprüfung im Bestand & Storno-Modal
import { confirmDialog } from './confirmDialog.js?v=20261207-215';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function checkDuplicates(ctx) {
  if (ctx._deduping) return;
  ctx._deduping = true;
  const btn = ctx.container?.querySelector('#btn-dedupe');
  if (btn) btn.disabled = true;
  try {
    const allActive = [];
    const seenIds = new Set();
    const coCol = ctx.hasCoColumn && ctx.coAvailable ? ', cost_object_id, accrual_months' : '';
    for (let from = 0; ; from += 1000) {
      const { data, error } = await ctx.sb
        .from('fin_documents')
        .select(`id, created_at, posting_date, doc_date, total_amount, status, source, raw_hash, merchant_id, ember_receipt_id, fin_merchants(name), fin_document_items(id, line_no, account_id, amount, description${coCol})`)
        .neq('status', 'reversed')
        .order('posting_date', { ascending: false })
        .order('id', { ascending: true })
        .range(from, from + 999);
      if (error) throw error;
      for (const doc of data || []) {
        const key = String(doc.id);
        if (seenIds.has(key)) continue;
        seenIds.add(key);
        allActive.push(doc);
      }
      if (!data || data.length < 1000) break;
    }

    const groups = window.FinParse.findDuplicateGroups(allActive, d => ctx.findBankItem(d), { maxDays: 2, amountTol: 0.01 });
    if (!groups.length) {
      ctx.dedupe = null;
      ctx.onNotify('Keine potenziellen Dubletten im Bestand gefunden.');
      renderDedupeModal(ctx);
      return;
    }

    const keepByGroup = new Map();
    groups.forEach((g, idx) => keepByGroup.set(idx, String(g.keepId)));
    ctx.dedupe = { groups, keepByGroup, reversing: false, progress: null, search: '', filter: 'all' };
    renderDedupeModal(ctx);
  } finally {
    ctx._deduping = false;
    if (btn) btn.disabled = false;
  }
}

export async function reverseDuplicateIds(ctx, docIds) {
  if (!ctx.dedupe || ctx.dedupe.reversing || !docIds.length) return;
  ctx.dedupe.reversing = true;
  ctx.dedupe.progress = { done: 0, total: docIds.length };
  renderDedupeModal(ctx);
  let done = 0;
  const revertedSnaps = [];
  const docById = new Map();
  for (const g of ctx.dedupe.groups) for (const d of g.docs) docById.set(String(d.id), d);
  try {
    for (const id of docIds) {
      const snap = docById.get(String(id)) ? ctx.snapshotDoc(docById.get(String(id))) : null;
      const { error } = await ctx.sb.rpc('fin_reverse_document', { p_doc_id: id });
      if (error) throw error;
      if (snap) revertedSnaps.push(snap);
      done++;
      if (ctx.dedupe) {
        ctx.dedupe.progress = { done, total: docIds.length };
        updateDedupeProgress(ctx);
      }
    }
    const reversedSet = new Set(docIds.map(String));
    const nextGroups = [];
    const nextKeep = new Map();
    for (let i = 0; i < ctx.dedupe.groups.length; i++) {
      const g = ctx.dedupe.groups[i];
      const remaining = g.docs.filter(d => !reversedSet.has(String(d.id)));
      if (remaining.length >= 2) {
        const prevKeep = ctx.dedupe.keepByGroup.get(i);
        const keepId = remaining.some(d => String(d.id) === prevKeep) ? prevKeep : String(remaining[0].id);
        nextKeep.set(nextGroups.length, keepId);
        nextGroups.push({
          ...g,
          docs: remaining,
          keepId,
          reverseIds: remaining.filter(d => String(d.id) !== keepId).map(d => d.id)
        });
      }
    }
    ctx.dedupe = nextGroups.length
      ? {
          groups: nextGroups,
          keepByGroup: nextKeep,
          reversing: false,
          progress: null,
          search: ctx.dedupe.search || '',
          filter: ctx.dedupe.filter || 'all'
        }
      : null;
    if (revertedSnaps.length) {
      ctx.pushUndo({
        label: revertedSnaps.length === 1 ? 'Dublette storniert' : `${revertedSnaps.length} Dubletten storniert`,
        recreateDocs: revertedSnaps
      });
    }
    ctx.onNotify(`${done} Dublette(n) storniert.`);
    renderDedupeModal(ctx);
    await ctx.refresh();
  } catch (e) {
    if (ctx.dedupe) {
      ctx.dedupe.reversing = false;
      ctx.dedupe.progress = null;
    }
    renderDedupeModal(ctx);
    throw e;
  }
}

export function closeDedupeModal(ctx) {
  if (ctx.dedupe?.reversing) return;
  ctx.dedupe = null;
  renderDedupeModal(ctx);
}

export function getDedupeGroupFlags(g) {
  let hasSplit = false;
  let has4990 = false;
  let hasCo = false;
  for (const doc of g.docs) {
    const items = doc.fin_document_items || [];
    if (items.some(i => i.description === 'Split-Buchung Bankseite')) hasSplit = true;
    if (items.some(i => String(i.account_id) === '4990')) has4990 = true;
    if (items.some(i => i.cost_object_id)) hasCo = true;
  }
  return { hasSplit, has4990, hasCo };
}

export function getFilteredDedupeGroups(ctx) {
  const d = ctx.dedupe;
  if (!d) return [];
  const q = (d.search || '').trim().toLowerCase();
  const coMap = new Map(ctx.costObjects.map(c => [c.id, c]));
  const out = [];
  for (let gIdx = 0; gIdx < d.groups.length; gIdx++) {
    const g = d.groups[gIdx];
    const flags = getDedupeGroupFlags(g);
    if (d.filter === 'split' && !flags.hasSplit) continue;
    if (d.filter === '4990' && !flags.has4990) continue;
    if (d.filter === 'co' && !flags.hasCo) continue;
    if (q) {
      const accName = ctx.getAccountName(g.account_id) || '';
      const amtStr = Number(g.amount || 0).toFixed(2).replace('.', ',');
      const hit = g.account_id.toLowerCase().includes(q)
        || accName.toLowerCase().includes(q)
        || amtStr.includes(q)
        || g.docs.some(doc => {
          if ((doc.posting_date || '').includes(q)) return true;
          if ((doc.fin_merchants?.name || '').toLowerCase().includes(q)) return true;
          if ((doc.source || '').toLowerCase().includes(q)) return true;
          return (doc.fin_document_items || []).some(i => {
            const co = i.cost_object_id ? coMap.get(i.cost_object_id) : null;
            return (i.description || '').toLowerCase().includes(q)
              || String(i.account_id || '').toLowerCase().includes(q)
              || (ctx.getAccountName(i.account_id) || '').toLowerCase().includes(q)
              || (co && `${co.code} ${co.name}`.toLowerCase().includes(q));
          });
        });
      if (!hit) continue;
    }
    out.push({ group: g, gIdx });
  }
  return out;
}

export function updateDedupeProgress(ctx) {
  const modal = document.getElementById('dedupe-modal');
  const prog = ctx.dedupe?.progress;
  if (!modal || !prog) return;
  const pct = prog.total ? Math.round((prog.done / prog.total) * 100) : 0;
  const lbl = modal.querySelector('#dedupe-progress-label');
  const pctEl = modal.querySelector('#dedupe-progress-pct');
  const bar = modal.querySelector('#dedupe-progress-bar');
  if (lbl) lbl.textContent = `Storniere ${prog.done} / ${prog.total}…`;
  if (pctEl) pctEl.textContent = `${pct} %`;
  if (bar) bar.style.width = `${pct}%`;
}

function renderDedupeGroupsHtml(ctx, filtered) {
  const d = ctx.dedupe;
  if (!d) return '';
  if (!filtered.length) {
    return '<div class="max-w-6xl mx-auto py-12 text-center text-sm text-zinc-500">Keine Gruppen entsprechen dem aktuellen Filter.</div>';
  }
  const eur = n => `${n >= 0 ? '+' : ''}${Number(n || 0).toFixed(2).replace('.', ',')} €`;
  const coMap = new Map(ctx.costObjects.map(c => [c.id, c]));

  const groupsHtml = filtered.map(({ group: g, gIdx }) => {
    const keepId = d.keepByGroup.get(gIdx);
    const span = g.minDate === g.maxDate ? g.minDate : `${g.minDate} bis ${g.maxDate}`;
    const rowsHtml = g.docs.map(doc => {
      const docId = String(doc.id);
      const isKeep = docId === keepId;
      const bank = ctx.findBankItem(doc);
      const counters = (doc.fin_document_items || []).filter(i => i.id !== bank.id);
      const has4990 = counters.some(i => String(i.account_id) === '4990');
      const isSplit = bank.description === 'Split-Buchung Bankseite';
      const catLabel = counters.map(i => `${i.account_id} ${ctx.getAccountName(i.account_id)}`).join(', ') || '–';
      const coIds = [...new Set(counters.map(i => i.cost_object_id).filter(Boolean))];
      const coBadges = coIds.map(id => {
        const co = coMap.get(id);
        return co ? `<span class="px-1.5 py-0.5 rounded text-[10px] bg-sky-500/15 text-sky-300 border border-sky-500/30">${esc(co.code)} · ${esc(co.name)}</span>` : '';
      }).join('');
      const party = doc.fin_merchants?.name || bank.description || '–';
      const purpose = counters.map(i => i.description).filter(Boolean).join(' · ') || bank.description || '';
      const createdLabel = doc.created_at
        ? new Date(doc.created_at).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
        : '';
      return `
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 py-2.5 px-3 rounded-lg ${isKeep ? 'bg-emerald-500/10 border border-emerald-500/35' : 'bg-zinc-950/70 border border-zinc-800 hover:border-zinc-700'}">
          <label class="flex items-start gap-3 min-w-0 cursor-pointer flex-1">
            <input type="radio" name="dedupe-keep-${gIdx}" value="${esc(docId)}" data-group="${gIdx}" class="dedupe-keep-radio mt-1 text-emerald-500 bg-zinc-900 border-zinc-600 focus:ring-0" ${isKeep ? 'checked' : ''} ${d.reversing ? 'disabled' : ''}>
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-1.5 text-xs">
                <span class="font-mono text-zinc-200">${esc(doc.posting_date)}</span>
                <span class="px-1.5 py-0.5 rounded text-[10px] ${has4990 ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30' : 'bg-zinc-800 text-zinc-300 border border-zinc-700'}">${esc(catLabel)}</span>
                ${coBadges}
                ${isSplit ? '<span class="px-1.5 py-0.5 rounded text-[10px] bg-purple-500/15 text-purple-300 border border-purple-500/30">Split-Buchung</span>' : ''}
                ${doc.source ? `<span class="text-[10px] text-zinc-500">${esc(doc.source)}</span>` : ''}
                ${createdLabel ? `<span class="text-[10px] text-zinc-500 font-mono">· ${esc(createdLabel)}</span>` : ''}
                ${doc.raw_hash ? '<span class="text-[10px] text-zinc-500">· CSV-Hash</span>' : ''}
                ${isKeep ? '<span class="text-[11px] font-medium text-emerald-400">✓ Behalten</span>' : ''}
              </div>
              <div class="text-sm font-medium text-zinc-100 mt-0.5 break-words">${esc(party)}</div>
              ${purpose && purpose !== party ? `<div class="text-xs text-zinc-400 break-words">${esc(purpose)}</div>` : ''}
            </div>
          </label>
          <div class="flex items-center justify-end gap-3 shrink-0">
            <span class="font-mono text-sm ${Number(bank.amount) >= 0 ? 'text-emerald-400' : 'text-zinc-200'}">${eur(bank.amount)}</span>
            ${!isKeep ? `<button type="button" data-doc-id="${esc(docId)}" ${d.reversing ? 'disabled' : ''} class="dedupe-reverse-one px-3 py-1.5 rounded-lg bg-red-600/85 hover:bg-red-500 disabled:opacity-50 text-white text-xs font-medium transition">Stornieren</button>` : '<span class="w-[74px] hidden sm:inline-block"></span>'}
          </div>
        </div>`;
    }).join('');

    return `
      <div class="border border-zinc-800 rounded-xl p-3 bg-zinc-900/75 space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400 px-1">
          <span><span class="font-mono text-zinc-500 mr-1.5">#${gIdx + 1}</span><b class="text-zinc-200">${esc(g.account_id)} ${esc(ctx.getAccountName(g.account_id))}</b> · ${esc(span)} · ${g.docs.length} Belege</span>
          <span class="font-mono font-semibold text-zinc-200">${eur(g.amount)}</span>
        </div>
        <div class="space-y-1.5">${rowsHtml}</div>
      </div>`;
  }).join('');

  return `<div class="max-w-6xl mx-auto space-y-3">${groupsHtml}</div>`;
}

function bindDedupeGroupEvents(ctx, modal) {
  modal.querySelectorAll('.dedupe-keep-radio').forEach(radio => {
    radio.addEventListener('change', () => {
      const gIdx = Number(radio.dataset.group);
      ctx.dedupe.keepByGroup.set(gIdx, radio.value);
      refreshDedupeBody(ctx);
    });
  });
  modal.querySelectorAll('.dedupe-reverse-one').forEach(btn => {
    btn.addEventListener('click', async () => {
      const docId = btn.dataset.docId;
      const ok = await confirmDialog({
        title: 'Dublette stornieren?',
        message: 'Der Beleg wird storniert (status = reversed). Ein eventueller CSV-Hash bleibt als Duplikatsperre erhalten.',
        confirmLabel: 'Stornieren',
        danger: true
      });
      if (!ok) return;
      reverseDuplicateIds(ctx, [docId]).catch(e => ctx.onNotify('Storno fehlgeschlagen: ' + (e.message || e)));
    });
  });
}

function refreshDedupeBody(ctx) {
  const modal = document.getElementById('dedupe-modal');
  const d = ctx.dedupe;
  if (!modal || !d) return;
  const filtered = getFilteredDedupeGroups(ctx);
  const wrap = modal.querySelector('#dedupe-groups-wrap');
  if (wrap) {
    const scrollTop = wrap.scrollTop;
    wrap.innerHTML = renderDedupeGroupsHtml(ctx, filtered);
    wrap.scrollTop = scrollTop;
    bindDedupeGroupEvents(ctx, modal);
  }
  const filteredToReverse = filtered.reduce((sum, { group, gIdx }) => {
    const keepId = d.keepByGroup.get(gIdx);
    return sum + group.docs.filter(doc => String(doc.id) !== keepId).length;
  }, 0);
  const revAllBtn = modal.querySelector('#dedupe-reverse-all');
  if (revAllBtn) {
    const hasFilter = (d.search || '').trim() !== '' || d.filter !== 'all';
    revAllBtn.classList.toggle('hidden', filteredToReverse === 0);
    revAllBtn.textContent = d.reversing
      ? 'Storniere…'
      : hasFilter
        ? `Gefilterte stornieren (${filteredToReverse})`
        : `Alle vorgeschlagenen stornieren (${filteredToReverse})`;
  }
}

export function renderDedupeModal(ctx) {
  let modal = document.getElementById('dedupe-modal');
  const d = ctx.dedupe;
  if (!d) {
    if (modal) modal.remove();
    document.body.style.overflow = '';
    if (ctx._dedupeEscHandler) {
      document.removeEventListener('keydown', ctx._dedupeEscHandler);
      ctx._dedupeEscHandler = null;
    }
    return;
  }

  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'dedupe-modal';
    modal.className = 'fixed inset-0 z-50 bg-zinc-950/95 backdrop-blur-sm flex flex-col text-zinc-100';
    document.body.appendChild(modal);
  }
  document.body.style.overflow = 'hidden';
  if (!ctx._dedupeEscHandler) {
    ctx._dedupeEscHandler = (e) => {
      if (e.key === 'Escape' && ctx.dedupe && !ctx.dedupe.reversing) {
        closeDedupeModal(ctx);
      }
    };
    document.addEventListener('keydown', ctx._dedupeEscHandler);
  }

  const totalDocs = d.groups.reduce((s, g) => s + g.docs.length, 0);
  const totalToReverse = d.groups.reduce((sum, g, idx) => {
    const keepId = d.keepByGroup.get(idx);
    return sum + g.docs.filter(doc => String(doc.id) !== keepId).length;
  }, 0);
  let splitCount = 0;
  let count4990 = 0;
  let countCo = 0;
  for (const g of d.groups) {
    const f = getDedupeGroupFlags(g);
    if (f.hasSplit) splitCount++;
    if (f.has4990) count4990++;
    if (f.hasCo) countCo++;
  }

  const filtered = getFilteredDedupeGroups(ctx);
  const filteredToReverse = filtered.reduce((sum, { group, gIdx }) => {
    const keepId = d.keepByGroup.get(gIdx);
    return sum + group.docs.filter(doc => String(doc.id) !== keepId).length;
  }, 0);
  const hasFilter = (d.search || '').trim() !== '' || d.filter !== 'all';
  const filterBtnCls = (key) => d.filter === key
    ? 'px-2.5 py-1 rounded-lg text-xs font-medium bg-amber-500/20 text-amber-300 border border-amber-500/40'
    : 'px-2.5 py-1 rounded-lg text-xs text-zinc-400 hover:text-zinc-200 bg-zinc-900 border border-zinc-800 hover:border-zinc-700';

  const prevScroll = modal.querySelector('#dedupe-groups-wrap')?.scrollTop || 0;
  const prog = d.progress;
  const progPct = prog?.total ? Math.round((prog.done / prog.total) * 100) : 0;

  modal.innerHTML = `
    <div class="shrink-0 border-b border-zinc-800 bg-zinc-900/95 px-4 sm:px-6 py-3.5">
      <div class="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
        <div>
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="text-base sm:text-lg font-semibold text-amber-300">Dublettenprüfung</h2>
            <span class="px-2 py-0.5 rounded-full text-xs bg-amber-500/15 text-amber-300 border border-amber-500/30">${d.groups.length} Gruppen</span>
            <span class="px-2 py-0.5 rounded-full text-xs bg-zinc-800 text-zinc-300 border border-zinc-700">${totalDocs} Belege</span>
            <span class="px-2 py-0.5 rounded-full text-xs bg-red-500/15 text-red-300 border border-red-500/30">${totalToReverse} zum Stornieren</span>
          </div>
          <p class="text-xs text-zinc-400 mt-0.5">Kriterium: gleiches Zahlungskonto, Betrag ±0,01 €, Datum ±2 Tage, gleicher Text. Wähle je Gruppe den Beleg zum Behalten.</p>
        </div>
        <div class="flex items-center gap-2">
          <button type="button" id="dedupe-reverse-all" ${d.reversing ? 'disabled' : ''} class="${filteredToReverse > 0 ? '' : 'hidden '}px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-xs sm:text-sm font-medium transition">
            ${d.reversing ? 'Storniere…' : hasFilter ? `Gefilterte stornieren (${filteredToReverse})` : `Alle vorgeschlagenen stornieren (${filteredToReverse})`}
          </button>
          <button type="button" id="dedupe-close" ${d.reversing ? 'disabled' : ''} class="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 text-xs sm:text-sm transition">
            Schließen
          </button>
        </div>
      </div>
      <div id="dedupe-progress" class="${d.reversing ? '' : 'hidden '}max-w-6xl mx-auto mt-3 space-y-1">
        <div class="flex justify-between text-[11px] text-zinc-400">
          <span id="dedupe-progress-label">${prog ? `Storniere ${prog.done} / ${prog.total}…` : 'Wird verarbeitet…'}</span>
          <span id="dedupe-progress-pct" class="font-mono">${progPct} %</span>
        </div>
        <div class="w-full h-2 bg-zinc-950 border border-zinc-800 rounded-full overflow-hidden">
          <div id="dedupe-progress-bar" class="h-full bg-red-500 transition-all duration-150" style="width: ${progPct}%"></div>
        </div>
      </div>
    </div>

    <div class="shrink-0 border-b border-zinc-800/80 bg-zinc-900/60 px-4 sm:px-6 py-2.5">
      <div class="max-w-6xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <input type="search" id="dedupe-search" value="${esc(d.search || '')}" ${d.reversing ? 'disabled' : ''} placeholder="Suche nach Händler, Verwendungszweck, Konto, Betrag oder Datum…" class="w-full sm:max-w-md px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-amber-500/60">
        <div class="flex flex-wrap items-center gap-1.5">
          <button type="button" data-dedupe-filter="all" ${d.reversing ? 'disabled' : ''} class="${filterBtnCls('all')}">Alle (${d.groups.length})</button>
          <button type="button" data-dedupe-filter="split" ${d.reversing ? 'disabled' : ''} class="${filterBtnCls('split')}">Split-Buchungen (${splitCount})</button>
          <button type="button" data-dedupe-filter="4990" ${d.reversing ? 'disabled' : ''} class="${filterBtnCls('4990')}">Mit 4990 (${count4990})</button>
          <button type="button" data-dedupe-filter="co" ${d.reversing ? 'disabled' : ''} class="${filterBtnCls('co')}">Mit Kostenträger (${countCo})</button>
        </div>
      </div>
    </div>

    <div id="dedupe-groups-wrap" class="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4">
      ${renderDedupeGroupsHtml(ctx, filtered)}
    </div>
  `;

  const wrap = modal.querySelector('#dedupe-groups-wrap');
  if (wrap && prevScroll) wrap.scrollTop = prevScroll;

  modal.querySelector('#dedupe-close')?.addEventListener('click', () => closeDedupeModal(ctx));
  modal.querySelector('#dedupe-search')?.addEventListener('input', (e) => {
    ctx.dedupe.search = e.target.value;
    refreshDedupeBody(ctx);
  });
  modal.querySelectorAll('[data-dedupe-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      ctx.dedupe.filter = btn.dataset.dedupeFilter;
      renderDedupeModal(ctx);
    });
  });
  bindDedupeGroupEvents(ctx, modal);
  modal.querySelector('#dedupe-reverse-all')?.addEventListener('click', async () => {
    const activeFiltered = getFilteredDedupeGroups(ctx);
    const ids = [];
    for (const { group, gIdx } of activeFiltered) {
      const keepId = ctx.dedupe.keepByGroup.get(gIdx);
      for (const doc of group.docs) {
        if (String(doc.id) !== keepId) ids.push(doc.id);
      }
    }
    if (!ids.length) return;
    const ok = await confirmDialog({
      title: `${ids.length} Dublette(n) stornieren?`,
      message: 'Alle nicht zum Behalten markierten Belege in der aktuellen Ansicht werden storniert (status = reversed).',
      confirmLabel: `${ids.length} stornieren`,
      danger: true
    });
    if (!ok) return;
    reverseDuplicateIds(ctx, ids).catch(e => ctx.onNotify('Storno fehlgeschlagen: ' + (e.message || e)));
  });
}
