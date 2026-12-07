// journalOpenItemsModal.js – Offene Postenliste (Klärung 4990, Ember 1900, Forderungen 1310, Pfand 1320)
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CATEGORIES = [
  { key: 'all', label: 'Alle' },
  { key: '4990', label: 'Klärung 4990', accountIds: ['4990'] },
  { key: '1900', label: 'Ember 1900', accountIds: ['1900'] },
  { key: '1310', label: 'Forderungen 1310', accountIds: ['1310', '1300'] },
  { key: '1320', label: 'Pfand 1320', accountIds: ['1320'] },
  { key: 'other', label: 'Sonstige' }
];

const BADGE_CLS = {
  '4990': 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  '1900': 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  '1310': 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  '1320': 'bg-teal-500/15 text-teal-300 border-teal-500/30',
  other: 'bg-zinc-700/40 text-zinc-300 border-zinc-600/40'
};

function formatEur(val) {
  const n = Math.round((Number(val) || 0) * 100) / 100 || 0;
  return `${n >= 0 ? '+' : '-'}${Math.abs(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}

function daysAgoLabel(dateStr) {
  if (!dateStr) return '';
  const ts = Date.parse(dateStr + 'T00:00:00Z');
  if (!Number.isFinite(ts)) return '';
  const today = new Date();
  const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const diff = Math.round((todayUtc - ts) / 86400000);
  if (diff <= 0) return 'heute';
  if (diff === 1) return 'gestern';
  return `vor ${diff} T.`;
}

function markSettledAccountEntries(entries, category) {
  const list = entries.filter(e => e.category === category);
  if (!list.length) return;
  const total = list.reduce((s, e) => s + (Number(e.amount) || 0), 0);
  if (Math.abs(total) < 0.01) {
    for (const e of list) e.isOpen = false;
    return;
  }
  const used = new Set();
  const pos = list.filter(e => e.amount > 0.005);
  const neg = list.filter(e => e.amount < -0.005);

  // 1. Gleicher Geschäftspartner + gegenläufiger Betrag bevorzugen
  for (const p of pos) {
    const match = neg.find(n =>
      !used.has(n.id) &&
      p.merchant === n.merchant &&
      Math.abs(p.amount + n.amount) <= 0.01
    );
    if (match) {
      used.add(p.id);
      used.add(match.id);
    }
  }
  // 2. Übrige gegenläufige Beträge auf demselben Konto abgleichen
  for (const p of pos) {
    if (used.has(p.id)) continue;
    const match = neg.find(n => !used.has(n.id) && Math.abs(p.amount + n.amount) <= 0.01);
    if (match) {
      used.add(p.id);
      used.add(match.id);
    }
  }
  for (const e of list) {
    e.isOpen = !used.has(e.id);
  }
}

function classifyOpenItems(ctx, docs) {
  const entries = [];
  const docById = new Map();

  for (const doc of docs) {
    docById.set(String(doc.id), doc);
    const items = doc.fin_document_items || [];
    const bankItem = ctx.findBankItem ? ctx.findBankItem(doc) : items[0];
    const merchant = doc.fin_merchants?.name || 'Ohne Geschäftspartner';
    const baseDesc = (bankItem?.description || items[0]?.description || '').trim();

    const items4990 = items.filter(i => String(i.account_id) === '4990');
    if (items4990.length) {
      const amt4990 = items4990.reduce((s, i) => s + (Number(i.amount) || 0), 0);
      const displayAmt = bankItem && String(bankItem.account_id) !== '4990' ? Number(bankItem.amount) || 0 : -amt4990;
      entries.push({
        id: `${doc.id}:4990`,
        docId: String(doc.id),
        category: '4990',
        accountId: '4990',
        date: doc.posting_date || doc.doc_date || '',
        merchant,
        description: baseDesc || items4990[0]?.description || '',
        notes: doc.notes || '',
        amount: displayAmt,
        rawAmount: amt4990,
        isOpen: true,
        status: doc.status,
        source: doc.source || ''
      });
    }

    const items1900 = items.filter(i => String(i.account_id) === '1900');
    const isEmberDoc = doc.source === 'ember_receipt' || items1900.length > 0;
    if (isEmberDoc) {
      const amt1900 = items1900.length
        ? items1900.reduce((s, i) => s + (Number(i.amount) || 0), 0)
        : (Number(doc.total_amount) || 0);
      entries.push({
        id: `${doc.id}:1900`,
        docId: String(doc.id),
        category: '1900',
        accountId: '1900',
        date: doc.posting_date || doc.doc_date || '',
        merchant,
        description: items1900[0]?.description || baseDesc || 'Ember-Kassenbon',
        notes: doc.notes || '',
        amount: amt1900,
        rawAmount: amt1900,
        isOpen: doc.status === 'open',
        status: doc.status,
        source: doc.source || ''
      });
    }

    const items1310 = items.filter(i => ['1310', '1300'].includes(String(i.account_id)));
    if (items1310.length) {
      const amt1310 = items1310.reduce((s, i) => s + (Number(i.amount) || 0), 0);
      entries.push({
        id: `${doc.id}:1310`,
        docId: String(doc.id),
        category: '1310',
        accountId: String(items1310[0].account_id),
        date: doc.posting_date || doc.doc_date || '',
        merchant,
        description: items1310.map(i => i.description).filter(Boolean).join(' · ') || baseDesc,
        notes: doc.notes || '',
        amount: amt1310,
        rawAmount: amt1310,
        isOpen: true,
        status: doc.status,
        source: doc.source || ''
      });
    }

    const items1320 = items.filter(i => String(i.account_id) === '1320');
    if (items1320.length) {
      const amt1320 = items1320.reduce((s, i) => s + (Number(i.amount) || 0), 0);
      entries.push({
        id: `${doc.id}:1320`,
        docId: String(doc.id),
        category: '1320',
        accountId: '1320',
        date: doc.posting_date || doc.doc_date || '',
        merchant,
        description: items1320.map(i => i.description).filter(Boolean).join(' · ') || baseDesc,
        notes: doc.notes || '',
        amount: amt1320,
        rawAmount: amt1320,
        isOpen: true,
        status: doc.status,
        source: doc.source || ''
      });
    }

    if (doc.status === 'open' && !items4990.length && !isEmberDoc) {
      entries.push({
        id: `${doc.id}:other`,
        docId: String(doc.id),
        category: 'other',
        accountId: bankItem?.account_id || '',
        date: doc.posting_date || doc.doc_date || '',
        merchant,
        description: baseDesc,
        notes: doc.notes || '',
        amount: Number(bankItem?.amount ?? doc.total_amount) || 0,
        rawAmount: Number(doc.total_amount) || 0,
        isOpen: true,
        status: doc.status,
        source: doc.source || ''
      });
    }
  }

  markSettledAccountEntries(entries, '1310');
  markSettledAccountEntries(entries, '1320');
  entries.sort((a, b) => (b.date || '').localeCompare(a.date || '') || String(b.docId).localeCompare(String(a.docId)));
  return { entries, docById };
}

function summarizeCategories(entries) {
  const sumFor = (cat) => {
    const list = entries.filter(e => e.category === cat);
    const openList = list.filter(e => e.isOpen);
    const total = openList.reduce((s, e) => s + (Number(e.amount) || 0), 0);
    return { count: openList.length, closedCount: list.length - openList.length, total: Math.round(total * 100) / 100 };
  };
  return {
    '4990': sumFor('4990'),
    '1900': sumFor('1900'),
    '1310': sumFor('1310'),
    '1320': sumFor('1320'),
    other: sumFor('other')
  };
}

function getFilteredEntries(state) {
  const q = (state.search || '').trim().toLowerCase();
  return state.entries.filter(e => {
    if (state.category !== 'all' && e.category !== state.category) return false;
    if (state.statusFilter === 'open' && !e.isOpen) return false;
    if (state.statusFilter === 'closed' && e.isOpen) return false;
    if (!q) return true;
    const hay = `${e.merchant} ${e.description} ${e.notes} ${e.accountId} ${e.date}`.toLowerCase();
    return hay.includes(q);
  });
}

function exportOpenItemsCsv(entries) {
  const rows = [
    ['Datum', 'Status', 'Kategorie', 'Konto', 'Geschäftspartner', 'Verwendungszweck', 'Notiz', 'Betrag'],
    ...entries.map(e => [
      e.date,
      e.isOpen ? 'Offen' : 'Geschlossen',
      CATEGORIES.find(c => c.key === e.category)?.label || e.category,
      e.accountId,
      e.merchant,
      e.description,
      e.notes,
      (Math.round((Number(e.amount) || 0) * 100) / 100).toFixed(2).replace('.', ',')
    ])
  ];
  const csv = window.FinReport?.toCsv
    ? window.FinReport.toCsv(rows)
    : '\ufeff' + rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `offene-posten-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function openOpenItemsModal(ctx) {
  if (ctx._loadingOpenItems) return;
  ctx._loadingOpenItems = true;
  const btn = ctx.container?.querySelector('#btn-open-items');
  if (btn) btn.disabled = true;
  try {
    const allActive = [];
    const seenIds = new Set();
    const coCol = ctx.hasCoColumn && ctx.coAvailable ? ', cost_object_id, accrual_months' : '';
    const notesCol = ctx.hasNotesColumn ? ', notes' : '';
    for (let from = 0; ; from += 1000) {
      const { data, error } = await ctx.sb
        .from('fin_documents')
        .select(`id, created_at, doc_date, posting_date, total_amount, status, source, ember_receipt_id, merchant_id${notesCol}, fin_merchants(name), fin_document_items(id, line_no, account_id, amount, description${coCol})`)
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

    const { entries, docById } = classifyOpenItems(ctx, allActive);
    ctx.openItems = {
      entries,
      docById,
      summary: summarizeCategories(entries),
      category: ctx.openItems?.category || 'all',
      statusFilter: ctx.openItems?.statusFilter || 'all',
      search: ctx.openItems?.search || ''
    };
    renderOpenItemsModal(ctx);
  } finally {
    ctx._loadingOpenItems = false;
    if (btn) btn.disabled = false;
  }
}

export function closeOpenItemsModal(ctx) {
  ctx.openItems = null;
  renderOpenItemsModal(ctx);
}

function renderRowsHtml(ctx, filtered) {
  if (!filtered.length) {
    return `<div class="max-w-5xl mx-auto py-12 text-center text-sm text-zinc-500">Keine offenen Posten in dieser Auswahl.</div>`;
  }
  return `
    <div class="max-w-5xl mx-auto divide-y divide-zinc-800/80 bg-zinc-950/60 border border-zinc-800 rounded-xl overflow-hidden">
      ${filtered.map(e => {
        const badgeCls = BADGE_CLS[e.category] || BADGE_CLS.other;
        const catLabel = CATEGORIES.find(c => c.key === e.category)?.label || e.category;
        const amtCls = e.amount > 0 ? 'text-emerald-400' : (e.amount < 0 ? 'text-rose-400' : 'text-zinc-300');
        const age = daysAgoLabel(e.date);
        const stateBadge = e.isOpen
          ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium shrink-0 bg-rose-500/15 text-rose-300 border-rose-500/30"><span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>Offen</span>`
          : `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium shrink-0 bg-emerald-500/15 text-emerald-300 border-emerald-500/30"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>Geschlossen</span>`;
        return `
          <div role="button" tabindex="0" data-oi-open="${esc(e.docId)}" class="px-3 sm:px-4 py-2.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-4 hover:bg-zinc-900/70 transition cursor-pointer ${e.isOpen ? 'border-l-2 border-l-rose-500/80' : 'border-l-2 border-l-emerald-500/70 opacity-80'}">
            <div class="flex items-center gap-2.5 min-w-0 flex-1">
              <div class="w-20 shrink-0">
                <div class="text-xs font-mono text-zinc-300">${esc(e.date)}</div>
                ${age ? `<div class="text-[10px] text-zinc-500">${esc(age)}</div>` : ''}
              </div>
              ${stateBadge}
              <span class="px-2 py-0.5 rounded-md border text-[11px] font-medium shrink-0 ${badgeCls}">${esc(catLabel)}</span>
              <div class="min-w-0 flex-1">
                <div class="text-sm font-medium text-zinc-100 truncate">${esc(e.merchant)}</div>
                <div class="text-xs text-zinc-400 truncate">${esc(e.description || '—')}${e.notes ? ` · <span class="text-zinc-500">${esc(e.notes)}</span>` : ''}</div>
              </div>
            </div>
            <div class="flex items-center gap-2 shrink-0 ml-auto">
              ${e.category === '1900' && e.status === 'open' ? `
                <button type="button" data-oi-clear="${esc(e.docId)}" class="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-sky-300 transition whitespace-nowrap">Geklärt</button>
              ` : ''}
              <span class="font-mono text-sm font-medium w-24 text-right ${amtCls}">${formatEur(e.amount)}</span>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function bindOpenItemsRowEvents(ctx, modal) {
  modal.querySelectorAll('[data-oi-open]').forEach(row => {
    const openDoc = () => {
      const doc = ctx.openItems?.docById?.get(String(row.dataset.oiOpen));
      if (!doc) return;
      closeOpenItemsModal(ctx);
      ctx.openModal(doc);
    };
    row.addEventListener('click', openDoc);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openDoc();
      }
    });
  });
  modal.querySelectorAll('[data-oi-clear]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const docId = btn.dataset.oiClear;
      btn.disabled = true;
      try {
        const { error } = await ctx.sb.from('fin_documents').update({ status: 'cleared' }).eq('id', docId);
        if (error) throw error;
        ctx.onNotify('Beleg als geklärt markiert.');
        await openOpenItemsModal(ctx);
        ctx.refresh().catch(() => {});
      } catch (err) {
        btn.disabled = false;
        ctx.onNotify('Fehler: ' + (err.message || err));
      }
    });
  });
}

function refreshOpenItemsBody(ctx) {
  const modal = document.getElementById('open-items-modal');
  const st = ctx.openItems;
  if (!modal || !st) return;
  const filtered = getFilteredEntries(st);
  const wrap = modal.querySelector('#oi-list-wrap');
  if (wrap) {
    wrap.innerHTML = renderRowsHtml(ctx, filtered);
    bindOpenItemsRowEvents(ctx, modal);
  }
  const countEl = modal.querySelector('#oi-filtered-count');
  if (countEl) {
    const sum = filtered.reduce((s, e) => s + (Number(e.amount) || 0), 0);
    countEl.textContent = `${filtered.length} Posten · Summe ${formatEur(sum)}`;
  }
  const filterJournalBtn = modal.querySelector('#oi-filter-journal');
  if (filterJournalBtn) {
    const cat = CATEGORIES.find(c => c.key === st.category);
    filterJournalBtn.classList.toggle('hidden', !cat?.accountIds);
  }
}

export function renderOpenItemsModal(ctx) {
  let modal = document.getElementById('open-items-modal');
  const st = ctx.openItems;
  if (!st) {
    if (modal) modal.remove();
    document.body.style.overflow = '';
    if (ctx._openItemsEscHandler) {
      document.removeEventListener('keydown', ctx._openItemsEscHandler);
      ctx._openItemsEscHandler = null;
    }
    return;
  }

  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'open-items-modal';
    modal.className = 'fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-5';
    document.body.appendChild(modal);
  }
  document.body.style.overflow = 'hidden';

  if (!ctx._openItemsEscHandler) {
    ctx._openItemsEscHandler = (e) => {
      if (e.key === 'Escape' && ctx.openItems && !document.querySelector('[role="alertdialog"]')) {
        closeOpenItemsModal(ctx);
      }
    };
    document.addEventListener('keydown', ctx._openItemsEscHandler);
  }

  const s = st.summary;
  const filtered = getFilteredEntries(st);
  const filteredSum = filtered.reduce((acc, e) => acc + (Number(e.amount) || 0), 0);
  const activeCat = CATEGORIES.find(c => c.key === st.category);

  const kpiCard = (key, title, info, tone) => {
    const active = st.category === key;
    const statusDot = info.count > 0 ? 'bg-rose-500' : 'bg-emerald-500';
    return `
      <button type="button" data-oi-cat="${key}" class="text-left p-2.5 sm:p-3 rounded-xl border transition ${active ? 'bg-zinc-800/90 border-emerald-500/60' : 'bg-zinc-950/70 border-zinc-800 hover:bg-zinc-900'}">
        <div class="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
          <span class="inline-flex items-center gap-1.5"><span class="w-1.5 h-1.5 rounded-full ${statusDot}"></span>${esc(title)}</span>
          <span class="font-mono text-zinc-500">${info.count} offen</span>
        </div>
        <div class="mt-1 font-mono text-sm sm:text-base font-semibold ${tone}">${formatEur(info.total)}</div>
      </button>
    `;
  };

  modal.innerHTML = `
    <div class="bg-zinc-900 border border-zinc-800 rounded-2xl w-full max-w-5xl h-[90vh] max-h-[90dvh] flex flex-col shadow-2xl overflow-hidden text-zinc-100">
      <div class="shrink-0 px-4 sm:px-5 py-3.5 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3 bg-zinc-950/60">
        <div>
          <h3 class="text-base font-semibold text-white">Offene Postenliste</h3>
          <p class="text-xs text-zinc-400">Klärungsfälle, offene Ember-Kassenbons sowie Forderungs- und Pfandkonten im gesamten Bestand.</p>
        </div>
        <div class="flex items-center gap-2">
          <button type="button" id="oi-refresh" class="h-8 px-2.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 transition">Aktualisieren</button>
          <button type="button" id="oi-export" class="h-8 px-2.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 transition">CSV-Export</button>
          <button type="button" id="oi-close" aria-label="Schließen" class="h-8 w-8 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-300 text-sm transition inline-flex items-center justify-center">✕</button>
        </div>
      </div>

      <div class="shrink-0 px-4 sm:px-5 py-3 border-b border-zinc-800 space-y-2.5 bg-zinc-900/80">
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          ${kpiCard('4990', 'Klärung 4990', s['4990'], 'text-amber-300')}
          ${kpiCard('1900', 'Ember-Bons 1900', s['1900'], 'text-sky-300')}
          ${kpiCard('1310', 'Forderungen 1310', s['1310'], 'text-emerald-300')}
          ${kpiCard('1320', 'Pfandguthaben 1320', s['1320'], 'text-teal-300')}
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <div class="flex bg-zinc-950 p-1 rounded-lg border border-zinc-800 text-xs overflow-x-auto max-w-full">
              ${CATEGORIES.filter(c => c.key !== 'other' || s.other.count > 0).map(c => `
                <button type="button" data-oi-cat="${c.key}" class="px-2.5 py-1 rounded whitespace-nowrap transition ${st.category === c.key ? 'bg-emerald-600 text-white' : 'text-zinc-400 hover:text-white'}">${esc(c.label)}</button>
              `).join('')}
            </div>
            <div class="flex bg-zinc-950 p-1 rounded-lg border border-zinc-800 text-xs">
              <button type="button" data-oi-status="all" class="px-2 py-1 rounded whitespace-nowrap transition ${st.statusFilter === 'all' ? 'bg-zinc-700 text-white' : 'text-zinc-400 hover:text-white'}">Alle</button>
              <button type="button" data-oi-status="open" class="inline-flex items-center gap-1.5 px-2 py-1 rounded whitespace-nowrap transition ${st.statusFilter === 'open' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-white'}"><span class="w-1.5 h-1.5 rounded-full ${st.statusFilter === 'open' ? 'bg-white' : 'bg-rose-500'}"></span>Offen</button>
              <button type="button" data-oi-status="closed" class="inline-flex items-center gap-1.5 px-2 py-1 rounded whitespace-nowrap transition ${st.statusFilter === 'closed' ? 'bg-emerald-600 text-white' : 'text-zinc-400 hover:text-white'}"><span class="w-1.5 h-1.5 rounded-full ${st.statusFilter === 'closed' ? 'bg-white' : 'bg-emerald-500'}"></span>Geschlossen</button>
            </div>
          </div>
          <div class="flex items-center gap-2 flex-1 sm:flex-initial sm:min-w-[260px]">
            <input id="oi-search" type="search" value="${esc(st.search)}" placeholder="Suche (Partner, Text, Datum…)" class="w-full h-8 bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500">
            <button type="button" id="oi-filter-journal" class="${activeCat?.accountIds ? '' : 'hidden '}h-8 px-2.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-emerald-300 whitespace-nowrap transition">Im Journal zeigen</button>
          </div>
        </div>
        <div id="oi-filtered-count" class="text-[11px] text-zinc-400 font-mono">${filtered.length} Posten · Summe ${formatEur(filteredSum)}</div>
      </div>

      <div id="oi-list-wrap" class="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 sm:p-5">
        ${renderRowsHtml(ctx, filtered)}
      </div>
    </div>
  `;

  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeOpenItemsModal(ctx);
  });
  modal.querySelector('#oi-close')?.addEventListener('click', () => closeOpenItemsModal(ctx));
  modal.querySelector('#oi-refresh')?.addEventListener('click', () => {
    openOpenItemsModal(ctx).catch(err => ctx.onNotify('Aktualisieren fehlgeschlagen: ' + (err.message || err)));
  });
  modal.querySelector('#oi-export')?.addEventListener('click', () => {
    exportOpenItemsCsv(getFilteredEntries(ctx.openItems));
  });
  modal.querySelectorAll('[data-oi-cat]').forEach(btn => {
    btn.addEventListener('click', () => {
      ctx.openItems.category = btn.dataset.oiCat;
      renderOpenItemsModal(ctx);
    });
  });
  modal.querySelectorAll('[data-oi-status]').forEach(btn => {
    btn.addEventListener('click', () => {
      ctx.openItems.statusFilter = btn.dataset.oiStatus;
      renderOpenItemsModal(ctx);
    });
  });
  modal.querySelector('#oi-search')?.addEventListener('input', (e) => {
    ctx.openItems.search = e.target.value;
    refreshOpenItemsBody(ctx);
  });
  modal.querySelector('#oi-filter-journal')?.addEventListener('click', () => {
    const cat = CATEGORIES.find(c => c.key === ctx.openItems?.category);
    if (!cat?.accountIds) return;
    const accFilter = cat.accountIds.filter(id => ctx.accounts?.some(a => String(a.id) === id));
    closeOpenItemsModal(ctx);
    if (cat.key === '4990') {
      ctx.filterMode = 'unassigned';
      ctx.filters = ctx.emptyFilters();
    } else {
      ctx.filterMode = 'active';
      ctx.filters = { ...ctx.emptyFilters(), category: accFilter.length ? accFilter : cat.accountIds };
    }
    ctx.refresh().catch(err => ctx.onNotify('Fehler beim Laden: ' + (err.message || err)));
  });

  bindOpenItemsRowEvents(ctx, modal);
}
