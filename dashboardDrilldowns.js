// dashboardDrilldowns.js – Fokussierte SAP Fiori Drilldown-Subpages (Analytical / Object Page -> Line Item).
// Rein funktionales Rendering; nutzt die bereits berechneten Daten aus report.js.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const eur0 = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const pct0 = n => (Number.isFinite(n) ? (n * 100).toLocaleString('de-DE', { maximumFractionDigits: 0 }) + ' %' : '–');
const safeNum = n => (Number.isFinite(Number(n)) ? Number(n) : 0);

/** Gemeinsamer Zurück-Header für jede Drilldown-Subpage. */
export function renderSubpageHeader({ title, subtitle = '', rightHtml = '' }) {
  return `<div class="flex flex-wrap items-center justify-between gap-2 bg-zinc-900/80 border border-zinc-800 rounded-2xl px-3.5 py-2.5">
    <div class="flex items-center gap-2.5 min-w-0">
      <button type="button" data-lp-back class="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium text-zinc-200 transition-colors">
        <span aria-hidden="true">←</span><span>Zurück</span>
      </button>
      <div class="min-w-0">
        <h2 class="text-sm sm:text-base font-semibold text-zinc-50 truncate">${esc(title)}</h2>
        ${subtitle ? `<p class="text-[11px] text-zinc-400 truncate">${esc(subtitle)}</p>` : ''}
      </div>
    </div>
    ${rightHtml ? `<div class="flex items-center gap-2 shrink-0">${rightHtml}</div>` : ''}
  </div>`;
}

/** 1. Drilldown „Vermögensansicht“: Bilanz- & Liquiditätsübersicht nach Sammelkonten (aufklappbar). */
export function renderWealthDrilldown({ breakdown, hasRealAssets, showTotalNw, openGroups }) {
  const rec = breakdown?.reconciliation || {};
  const assetGroups = breakdown?.assetGroups || [];
  const liabGroups = breakdown?.liabilityGroups || [];
  const warnings = breakdown?.warnings || [];

  const renderGroupList = (groups, tone) => {
    if (!groups.length) return '<p class="text-xs text-zinc-500 py-3">Keine Positionen vorhanden.</p>';
    return `<div class="divide-y divide-zinc-800/80">
      ${groups.map(g => {
        const key = `${tone}:${g.id}`;
        const isOpen = openGroups.has(key);
        const kids = (g.children || []).filter(c => Math.abs(safeNum(c.amount)) >= 0.005);
        const childrenHtml = isOpen ? `<div class="pl-6 pr-2 pb-2.5 space-y-1">
          ${kids.map(c => `<button type="button" data-drill-nw-acc="${esc(c.id)}" data-drill-nw-name="${esc(c.name)}" class="w-full flex items-center justify-between gap-2 text-xs py-1.5 px-2 rounded-lg hover:bg-zinc-800/60 transition-colors text-left">
            <span class="min-w-0 flex items-center gap-1.5 truncate">
              <span class="font-mono text-[11px] text-zinc-500 shrink-0">${esc(c.id)}</span>
              <span class="text-zinc-300 truncate">${esc(c.name)}</span>
              ${c.isSynthetic ? '<span class="text-[10px] px-1 py-0 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">Sachwert</span>' : ''}
            </span>
            <span class="font-mono tabular-nums text-zinc-200 shrink-0">${esc(eur(c.amount))}</span>
          </button>`).join('')}
        </div>` : '';
        return `<div>
          <button type="button" data-dd-nw-toggle="${esc(key)}" class="w-full flex items-center justify-between gap-2 py-2.5 px-2 hover:bg-zinc-800/40 rounded-lg transition-colors text-left">
            <span class="flex items-center gap-2 min-w-0">
              <span class="text-zinc-500 text-xs transition-transform inline-block ${isOpen ? 'rotate-90' : ''}">›</span>
              <span class="font-mono text-xs text-zinc-500 shrink-0">${esc(g.id)}</span>
              <span class="text-sm font-medium text-zinc-100 truncate">${esc(g.name)}</span>
              <span class="text-[10px] text-zinc-500 shrink-0">(${kids.length})</span>
            </span>
            <span class="font-mono text-sm tabular-nums font-semibold shrink-0 ${safeNum(g.amount) < 0 ? 'text-amber-400' : (tone === 'asset' ? 'text-emerald-400' : 'text-zinc-200')}">${esc(eur(g.amount))}</span>
          </button>
          ${childrenHtml}
        </div>`;
      }).join('')}
    </div>`;
  };

  const modeToggle = hasRealAssets ? `
    <div class="inline-flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-xs">
      <button type="button" data-nw-mode="liquid" class="px-2.5 py-1 rounded ${!showTotalNw ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Nur liquide Mittel</button>
      <button type="button" data-nw-mode="total" class="px-2.5 py-1 rounded ${showTotalNw ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Inkl. Sachwerte</button>
    </div>` : '';

  const header = renderSubpageHeader({
    title: 'Vermögensansicht & Bilanz',
    subtitle: 'Aktiva (1xxx) vs. Passiva (21xx) nach Sammelkonten – Klick auf ein Konto öffnet Einzelbelege',
    rightHtml: modeToggle
  });

  const warnHtml = warnings.length ? `<div class="bg-amber-500/10 border border-amber-500/30 rounded-xl px-3.5 py-2.5 text-xs text-amber-200 space-y-1">
    ${warnings.slice(0, 4).map(w => `<div>• ${esc(w.text)}</div>`).join('')}
  </div>` : '';

  return `<div class="space-y-4">
    ${header}
    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div class="stash-card rounded-2xl p-4">
        <div class="text-[11px] uppercase tracking-wider text-zinc-500">Aktiva gesamt</div>
        <div class="text-2xl font-mono tabular-nums font-semibold text-emerald-400 mt-1">${esc(eur(rec.assetsTotal))}</div>
      </div>
      <div class="stash-card rounded-2xl p-4">
        <div class="text-[11px] uppercase tracking-wider text-zinc-500">Passiva / Verbindlichkeiten</div>
        <div class="text-2xl font-mono tabular-nums font-semibold text-zinc-200 mt-1">${esc(eur(rec.liabilities))}</div>
      </div>
      <div class="stash-card rounded-2xl p-4">
        <div class="text-[11px] uppercase tracking-wider text-zinc-500">${showTotalNw ? 'Gesamtvermögen' : 'Nettovermögen'}</div>
        <div class="text-2xl font-mono tabular-nums font-semibold mt-1 ${safeNum(rec.net) >= 0 ? 'text-zinc-50' : 'text-amber-400'}">${esc(eur(rec.net))}</div>
      </div>
    </div>
    ${warnHtml}
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
      <section class="stash-card rounded-2xl p-4">
        <h3 class="text-sm font-semibold text-zinc-100 mb-2">Aktiva (1xxx)</h3>
        ${renderGroupList(assetGroups, 'asset')}
      </section>
      <section class="stash-card rounded-2xl p-4">
        <h3 class="text-sm font-semibold text-zinc-100 mb-2">Passiva (2xxx)</h3>
        ${renderGroupList(liabGroups, 'liab')}
      </section>
    </div>
  </div>`;
}

/** 2. Drilldown „Deckungsbeitragsrechnung (DB)“: Periodenvergleich + aufklappbare Sachkonten-Kaskade. */
export function renderDbDrilldown({ cur, old, avg6, dbCascadeHtml, rangeLabel }) {
  const header = renderSubpageHeader({
    title: 'Deckungsbeitragsrechnung (DB)',
    subtitle: `${rangeLabel || ''} · Vergleich mit Vorperiode & Ø ${avg6?.monthsUsed || 0} Monate`
  });

  const cmpRows = [
    { label: 'Einnahmen (3xxx)', now: cur?.income, prev: old?.income, avg: avg6?.income, tone: 'text-emerald-400' },
    { label: 'DB I (nach Fixkosten)', now: cur?.cascade?.db1, prev: old?.cascade?.db1, avg: avg6?.cascade?.db1, bold: true },
    { label: 'DB II (nach variablen Kosten)', now: cur?.cascade?.db2, prev: old?.cascade?.db2, avg: avg6?.cascade?.db2, bold: true },
    { label: 'Rest / DB III (Überschuss)', now: cur?.cascade?.rest, prev: old?.cascade?.rest, avg: avg6?.cascade?.rest, bold: true }
  ];

  const cmpCardsHtml = `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
    ${cmpRows.map(r => {
      const now = safeNum(r.now);
      const diffAvg = avg6?.monthsUsed ? now - safeNum(r.avg) : null;
      const toneCls = r.tone || (now >= 0 ? 'text-zinc-100' : 'text-amber-400');
      return `<div class="stash-card rounded-2xl p-3.5">
        <div class="text-[11px] text-zinc-400 truncate">${esc(r.label)}</div>
        <div class="text-xl font-mono tabular-nums font-semibold mt-1 ${toneCls}">${esc(eur(now))}</div>
        <div class="flex flex-wrap items-center justify-between gap-1 text-[11px] text-zinc-500 mt-1.5 font-mono tabular-nums">
          <span>Vorper.: ${old ? esc(eur0(r.prev)) : '–'}</span>
          <span>Ø ${avg6?.monthsUsed || 0}M: ${avg6?.monthsUsed ? esc(eur0(r.avg)) : '–'}</span>
        </div>
        ${diffAvg != null ? `<div class="text-[10px] mt-1 ${diffAvg >= 0 ? 'text-emerald-400' : 'text-amber-400'}">${diffAvg >= 0 ? '▲' : '▼'} ${esc(eur0(Math.abs(diffAvg)))} vs. Ø</div>` : ''}
      </div>`;
    }).join('')}
  </div>`;

  return `<div class="space-y-4">
    ${header}
    ${cmpCardsHtml}
    <section class="stash-card rounded-2xl p-4">
      <h3 class="text-sm font-semibold text-zinc-100 mb-3">Gestaffelte DB-Kaskade (aufklappbar nach Sachkonto)</h3>
      ${dbCascadeHtml}
    </section>
  </div>`;
}

/** 3. Drilldown „Einnahmen & Ausgaben je Monat“: 12-Monats-Chart mit Saldo-Linie + Tabelle + Line Items. */
export function renderMonthlyDrilldown({ series, selectedMonth, monthDocs, monthLabel, monthShort, isMobile }) {
  const header = renderSubpageHeader({
    title: 'Einnahmen & Ausgaben je Monat',
    subtitle: '12-Monats-Verlauf mit Saldo-Linie · Klick auf einen Monat filtert die Einzelbuchungen'
  });

  const list = (series || []).slice(-12);
  const hasData = list.some(s => Math.abs(safeNum(s.income)) >= 0.005 || Math.abs(safeNum(s.expense)) >= 0.005);
  const sel = list.find(s => s.month === selectedMonth) || (list.length ? list[list.length - 1] : null);

  let chartHtml = '<p class="text-sm text-zinc-500 py-8 text-center">Noch keine Buchungen im 12-Monats-Fenster.</p>';
  if (hasData && list.length) {
    const W = 720, H = 220, pl = 10, pr = 10, pt = 14, pb = 28;
    const maxBar = Math.max(1, ...list.map(s => Math.max(safeNum(s.income), safeNum(s.expense))));
    const minNet = Math.min(0, ...list.map(s => safeNum(s.net)));
    const maxNet = Math.max(maxBar * 0.5, ...list.map(s => safeNum(s.net)));
    const netSpan = Math.max(1, maxNet - minNet);

    const slotW = (W - pl - pr) / list.length;
    const yBar = v => pt + (H - pt - pb) * (1 - Math.max(0, v) / maxBar);
    const yNet = v => pt + (H - pt - pb) * (1 - (v - minNet) / netSpan);

    const linePts = list.map((s, i) => `${(pl + i * slotW + slotW / 2).toFixed(1)},${yNet(safeNum(s.net)).toFixed(1)}`).join(' ');
    const bars = list.map((s, i) => {
      const cx = pl + i * slotW + slotW / 2;
      const bw = Math.max(4, Math.min(18, slotW * 0.3));
      const isSel = sel && s.month === sel.month;
      const incH = Math.max(s.income > 0 ? 2 : 0, H - pb - yBar(s.income));
      const expH = Math.max(s.expense > 0 ? 2 : 0, H - pb - yBar(s.expense));
      return `<g class="monthly-chart-col${isSel ? ' is-selected' : ''}" data-dd-month="${esc(s.month)}" data-tip-month-label="${esc(monthLabel(s.month))}" data-tip-income="${safeNum(s.income).toFixed(2)}" data-tip-expense="${safeNum(s.expense).toFixed(2)}" data-tip-net="${safeNum(s.net).toFixed(2)}">
        <rect class="monthly-chart-hit-bg" x="${(pl + i * slotW + 2).toFixed(1)}" y="${pt - 6}" width="${(slotW - 4).toFixed(1)}" height="${H - pt + 2}" rx="6" fill="${isSel ? 'rgba(16,185,129,0.12)' : 'transparent'}"/>
        <rect x="${(cx - bw - 1).toFixed(1)}" y="${(H - pb - incH).toFixed(1)}" width="${bw.toFixed(1)}" height="${incH.toFixed(1)}" rx="2.5" fill="#10b981" opacity="${isSel ? '1' : '0.8'}" pointer-events="none"/>
        <rect x="${(cx + 1).toFixed(1)}" y="${(H - pb - expH).toFixed(1)}" width="${bw.toFixed(1)}" height="${expH.toFixed(1)}" rx="2.5" fill="#71717a" opacity="${isSel ? '1' : '0.75'}" pointer-events="none"/>
        <circle cx="${cx.toFixed(1)}" cy="${yNet(safeNum(s.net)).toFixed(1)}" r="${isSel ? '4.5' : '3'}" fill="${safeNum(s.net) >= 0 ? '#38bdf8' : '#f59e0b'}" stroke="#09090b" stroke-width="1.5" pointer-events="none"/>
        <text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="10" font-weight="${isSel ? '700' : '400'}" fill="${isSel ? '#f4f4f5' : '#71717a'}" pointer-events="none">${esc(monthShort(s.month))}</text>
        <rect x="${(pl + i * slotW).toFixed(1)}" y="0" width="${slotW.toFixed(1)}" height="${H}" fill="transparent"/>
      </g>`;
    }).join('');

    chartHtml = `<div class="monthly-chart-wrap" data-monthly-chart>
      <div class="monthly-chart-scroll">
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" class="monthly-chart-svg" role="img" aria-label="12-Monats-Balkendiagramm mit Saldo-Linie">
          <line x1="${pl}" y1="${H - pb}" x2="${W - pr}" y2="${H - pb}" stroke="var(--border)" stroke-width="1"/>
          ${bars}
          <polyline fill="none" stroke="#38bdf8" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${linePts}" opacity="0.9" pointer-events="none"/>
        </svg>
      </div>
      <div class="monthly-chart-tooltip" data-monthly-tip hidden role="tooltip" aria-hidden="true"></div>
    </div>
    <div class="monthly-chart-legend flex flex-wrap items-center gap-4 text-[11px] text-zinc-400 mt-1.5">
      <span class="flex items-center gap-1.5"><i class="w-2.5 h-2.5 rounded-sm bg-emerald-500"></i>Einnahmen</span>
      <span class="flex items-center gap-1.5"><i class="w-2.5 h-2.5 rounded-sm bg-zinc-500"></i>Ausgaben</span>
      <span class="flex items-center gap-1.5"><i class="w-3 h-0.5 bg-sky-400 inline-block"></i>Saldo-Linie</span>
    </div>`;
  }

  const rowsDesc = [...list].reverse();
  const tableHtml = rowsDesc.length ? `<div class="divide-y divide-zinc-800/70">
    ${rowsDesc.map(s => {
      const isSel = sel && s.month === sel.month;
      const net = safeNum(s.net);
      return `<button type="button" data-dd-month="${esc(s.month)}" class="w-full flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-left transition-colors ${isSel ? 'bg-emerald-500/10 ring-1 ring-emerald-500/30' : 'hover:bg-zinc-800/50'}">
        <span class="text-sm font-medium text-zinc-100 min-w-[7rem]">${esc(monthLabel(s.month))}</span>
        <div class="flex items-center gap-3 sm:gap-5 font-mono text-xs tabular-nums">
          <span class="text-emerald-400">+${esc(eur0(s.income))}</span>
          <span class="text-zinc-300">−${esc(eur0(s.expense))}</span>
          <span class="font-semibold min-w-[5.2rem] text-right ${net >= 0 ? 'text-emerald-400' : 'text-amber-400'}">${net > 0 ? '+' : ''}${esc(eur(net))}</span>
        </div>
      </button>`;
    }).join('')}
  </div>` : '<p class="text-xs text-zinc-500">Keine Monate verfügbar.</p>';

  const lineItemsHtml = (monthDocs || []).length ? `<div class="divide-y divide-zinc-800/60">
    ${monthDocs.slice(0, 80).map(d => `<button type="button" data-dd-open-doc="${esc(d.id)}" class="w-full flex items-center justify-between gap-3 py-2 px-2 hover:bg-zinc-800/50 rounded-lg text-left transition-colors">
      <div class="min-w-0">
        <div class="text-xs sm:text-sm text-zinc-100 truncate">${esc(d.merchant || d.description || 'Beleg')}</div>
        <div class="text-[11px] text-zinc-500 truncate font-mono">${esc(d.posting_date || '')}${d.accountSummary ? ' · ' + esc(d.accountSummary) : ''}</div>
      </div>
      <span class="font-mono text-xs sm:text-sm tabular-nums shrink-0 ${safeNum(d.flowAmount) >= 0 ? 'text-emerald-400' : 'text-zinc-200'}">${safeNum(d.flowAmount) > 0 ? '+' : ''}${esc(eur(d.flowAmount))}</span>
    </button>`).join('')}
  </div>` : '<p class="text-xs text-zinc-500 py-3">Keine operativen Ertrags-/Aufwandsbuchungen in diesem Monat.</p>';

  return `<div class="space-y-4">
    ${header}
    <section class="stash-card rounded-2xl p-4">${chartHtml}</section>
    <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
      <section class="lg:col-span-5 stash-card rounded-2xl p-4">
        <h3 class="text-sm font-semibold text-zinc-100 mb-2">Monatsübersicht</h3>
        ${tableHtml}
      </section>
      <section class="lg:col-span-7 stash-card rounded-2xl p-4">
        <div class="flex items-center justify-between gap-2 mb-2">
          <h3 class="text-sm font-semibold text-zinc-100">Einzelbuchungen ${sel ? '· ' + esc(monthLabel(sel.month)) : ''}</h3>
          ${sel ? `<button type="button" data-dd-journal-month="${esc(sel.month)}" class="text-xs text-emerald-400 hover:text-emerald-300 underline whitespace-nowrap">Im Journal öffnen →</button>` : ''}
        </div>
        ${lineItemsHtml}
      </section>
    </div>
  </div>`;
}

const fmtDateDe = iso => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(iso || '');
};

/** 4a. Detailansicht „Innenaufträge“: Desktop 2-spaltig (45/55), Mobile 1-spaltig mit Sub-Views. */
export function renderInternalOrderDetailView({
  analysis, selectedId, sort = 'amount_desc', year = '', search = '', groupBy = 'category',
  accountFilter = null, isMobile = false, mobileLevel = 'list', hasCo = true
}) {
  const modeToggle = `<div class="inline-flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-xs">
    <button type="button" data-lp-co-mode="io" class="px-2.5 py-1 rounded stash-brand-grad font-semibold">Innenaufträge</button>
    <button type="button" data-lp-co-mode="cc" class="px-2.5 py-1 rounded text-zinc-400 hover:text-zinc-200">Kostenstellen</button>
  </div>`;

  const rows = analysis?.rows || [];
  const years = analysis?.years || [];
  const maxAmount = Math.max(1, safeNum(analysis?.maxAmount));
  const selectedRow = rows.find(r => r.id === selectedId) || rows[0] || null;

  const header = renderSubpageHeader({
    title: 'Innenaufträge',
    subtitle: `${rows.length} Aufträge · Summe ${eur0(analysis?.totalSum || 0)}${year ? ` · Jahr ${year}` : ' · Alle Jahre'}`,
    rightHtml: modeToggle
  });

  if (!hasCo) {
    return `<div class="space-y-4">${header}<div class="stash-card rounded-2xl p-6 text-center text-sm text-zinc-500">CO-Modul ist nicht aktiviert.</div></div>`;
  }

  const sortOpts = [
    ['amount_desc', 'Betrag ↓'],
    ['amount_asc', 'Betrag ↑'],
    ['recent', 'Zuletzt bebucht'],
    ['count_desc', 'Buchungen ×'],
    ['name_asc', 'Name (A–Z)']
  ];

  const toolbarHtml = `<div class="space-y-2 pb-3 border-b border-zinc-800/80">
    <div class="flex flex-wrap items-center gap-1.5">
      <input type="search" data-io-search value="${esc(search)}" placeholder="IA suchen…" aria-label="Innenauftrag suchen"
        class="flex-1 min-w-[140px] h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-emerald-500/60 focus:outline-none text-xs text-zinc-100 placeholder-zinc-500"/>
      <select data-io-sort aria-label="Sortierung" class="h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 focus:outline-none focus:border-emerald-500/60">
        ${sortOpts.map(([k, l]) => `<option value="${k}" ${sort === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}
      </select>
      <select data-io-year aria-label="Jahr filtern" class="h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 focus:outline-none focus:border-emerald-500/60">
        <option value="" ${!year ? 'selected' : ''}>Alle Jahre</option>
        ${years.map(y => `<option value="${esc(y)}" ${year === y ? 'selected' : ''}>${esc(y)}</option>`).join('')}
      </select>
    </div>
    <div class="flex items-center justify-between gap-2 text-[11px]">
      <span class="text-zinc-500">Balkensegmente:</span>
      <div class="inline-flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-[10px]">
        <button type="button" data-io-groupby="category" class="px-2 py-0.5 rounded ${groupBy !== 'cost_center' ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Kostenart</button>
        <button type="button" data-io-groupby="cost_center" class="px-2 py-0.5 rounded ${groupBy === 'cost_center' ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Kostenstelle</button>
      </div>
    </div>
  </div>`;

  const renderBarList = () => {
    if (!rows.length) {
      return '<p class="text-xs text-zinc-500 py-6 text-center">Keine Innenaufträge für den aktuellen Filter gefunden.</p>';
    }
    return `<div class="space-y-1.5 ${isMobile ? '' : 'max-h-[calc(100vh-17rem)] overflow-y-auto pr-1 [scrollbar-width:thin]'}">
      ${rows.map(r => {
        const isSel = !isMobile && selectedRow && r.id === selectedRow.id;
        const segs = groupBy === 'cost_center' ? (r.byCostCenter || []) : (r.byCluster || []);
        const segSum = segs.reduce((s, x) => s + Math.max(0, safeNum(x.amount)), 0) || Math.max(1, r.totalAmount);
        const barW = r.totalAmount <= 0 ? 0 : Math.min(100, Math.max(4, (r.totalAmount / maxAmount) * 100));
        const segHtml = segs.map(s => `<div style="width:${((Math.max(0, s.amount) / segSum) * 100).toFixed(1)}%;background-color:${s.color}" title="${esc(s.label)}: ${esc(eur(s.amount))}" class="h-full first:rounded-l-full last:rounded-r-full"></div>`).join('');
        const topSeg = segs[0];
        const sharePct = topSeg && segSum > 0 ? pct0(topSeg.amount / segSum) : '';
        return `<button type="button" data-io-select="${esc(r.id)}" class="w-full text-left rounded-xl px-2.5 py-2 transition-colors ${isSel ? 'bg-emerald-500/10 ring-1 ring-emerald-500/40' : 'hover:bg-zinc-800/45'}">
          <div class="flex items-baseline justify-between gap-2 text-xs mb-1">
            <span class="text-zinc-100 font-medium truncate min-w-0">${r.code ? `<span class="font-mono text-[10px] text-zinc-500 mr-1">${esc(r.code)}</span>` : ''}${esc(r.name)}</span>
            <span class="font-mono text-zinc-200 tabular-nums font-semibold shrink-0">${esc(eur(r.totalAmount))}</span>
          </div>
          <div class="ovp-bar-track-lg"><div class="h-full flex" style="width:${barW.toFixed(1)}%">${segHtml}</div></div>
          <div class="flex items-center justify-between gap-2 text-[10px] text-zinc-500 mt-1">
            <span class="truncate">${topSeg ? `${esc(topSeg.label)} ${esc(sharePct)}` : '–'}</span>
            <span class="font-mono tabular-nums shrink-0">${r.count}×${r.lastBookingDate ? ` · ${esc(fmtDateDe(r.lastBookingDate))}` : ''}</span>
          </div>
        </button>`;
      }).join('')}
    </div>`;
  };

  const renderCategoriesPanel = (row) => {
    const parents = row?.byParentAccount || [];
    if (!parents.length) return '<p class="text-xs text-zinc-500 py-3">Keine Kostenarten für diesen Innenauftrag vorhanden.</p>';
    const denom = Math.max(0.01, safeNum(row.totalAmount));
    return `<div class="space-y-2">
      ${parents.map(p => {
        const pActive = accountFilter?.type === 'parent' && accountFilter.id === p.id;
        const pShare = Math.max(0, safeNum(p.amount)) / denom;
        const pBarW = Math.min(100, Math.max(2, pShare * 100));
        return `<div class="rounded-xl border border-zinc-800/70 bg-zinc-950/50 overflow-hidden">
          <button type="button" data-io-acc-filter="parent:${esc(p.id)}" class="w-full text-left px-3 py-2 transition-colors ${pActive ? 'bg-emerald-500/15 ring-1 ring-inset ring-emerald-500/40' : 'hover:bg-zinc-800/40'}">
            <div class="flex items-center justify-between gap-2 text-xs">
              <span class="flex items-center gap-1.5 min-w-0 font-semibold text-zinc-100">
                <i class="w-2 h-2 rounded-sm shrink-0" style="background-color:${p.color}"></i>
                <span class="font-mono text-[11px] text-zinc-500 shrink-0">${esc(p.id)}</span>
                <span class="truncate">${esc(p.name)}</span>
              </span>
              <span class="font-mono tabular-nums text-zinc-100 shrink-0">${esc(eur(p.amount))} <span class="text-zinc-500 font-normal">${esc(pct0(pShare))} · ${p.count}×</span></span>
            </div>
            <div class="ovp-bar-track mt-1.5"><div class="h-full rounded-full" style="width:${pBarW.toFixed(1)}%;background-color:${p.color}"></div></div>
          </button>
          ${(p.children || []).length ? `<div class="divide-y divide-zinc-800/40 border-t border-zinc-800/50">
            ${p.children.map(ch => {
              const cActive = accountFilter?.type === 'leaf' && accountFilter.id === ch.id;
              const cShare = Math.max(0, safeNum(ch.amount)) / denom;
              const cBarW = Math.min(100, Math.max(2, cShare * 100));
              return `<button type="button" data-io-acc-filter="leaf:${esc(ch.id)}" class="w-full text-left pl-6 pr-3 py-1.5 transition-colors ${cActive ? 'bg-emerald-500/15 ring-1 ring-inset ring-emerald-500/40' : 'hover:bg-zinc-800/35'}">
                <div class="flex items-center justify-between gap-2 text-[11px]">
                  <span class="min-w-0 truncate text-zinc-300"><span class="font-mono text-zinc-500 mr-1">${esc(ch.id)}</span>${esc(ch.name)}</span>
                  <span class="font-mono tabular-nums text-zinc-300 shrink-0">${esc(eur(ch.amount))} <span class="text-zinc-500">${esc(pct0(cShare))} · ${ch.count}×</span></span>
                </div>
                <div class="ovp-bar-track mt-1" style="height:4px"><div class="h-full rounded-full opacity-75" style="width:${cBarW.toFixed(1)}%;background-color:${ch.color}"></div></div>
              </button>`;
            }).join('')}
          </div>` : ''}
        </div>`;
      }).join('')}
    </div>`;
  };

  const getFilteredItems = (row) => {
    const all = row?.lineItems || [];
    if (!accountFilter) return all;
    if (accountFilter.type === 'parent') return all.filter(it => it.parentAccountId === accountFilter.id);
    return all.filter(it => it.accountId === accountFilter.id);
  };

  const getFilterLabel = (row) => {
    if (!accountFilter || !row) return '';
    for (const p of row.byParentAccount || []) {
      if (accountFilter.type === 'parent' && p.id === accountFilter.id) return `${p.id} ${p.name}`;
      if (accountFilter.type === 'leaf') {
        const ch = (p.children || []).find(c => c.id === accountFilter.id);
        if (ch) return `${ch.id} ${ch.name}`;
      }
    }
    return accountFilter.id;
  };

  const renderLineItemsPanel = (row) => {
    const items = getFilteredItems(row);
    const filterLabel = getFilterLabel(row);
    const filterChip = filterLabel
      ? `<button type="button" data-io-acc-clear class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-[11px] hover:bg-emerald-500/25">
          <span>${esc(filterLabel)}</span><span aria-hidden="true">×</span>
        </button>`
      : '';
    const sumItems = items.reduce((s, it) => s + safeNum(it.amount), 0);

    if (!items.length) {
      return `<div class="space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2"><h4 class="text-xs uppercase tracking-wider font-semibold text-zinc-400">Einzelposten (0)</h4>${filterChip}</div>
        <p class="text-xs text-zinc-500 py-3">Keine Buchungszeilen für diesen Filter.</p>
      </div>`;
    }

    const listBody = isMobile
      ? `<div class="divide-y divide-zinc-800/60">
          ${items.slice(0, 150).map(it => `<button type="button" data-dd-open-doc="${esc(it.docId)}" class="w-full text-left py-2.5 px-1 hover:bg-zinc-800/40 rounded-lg transition-colors">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="text-xs font-medium text-zinc-100 truncate">${esc(it.merchant)}${it.description ? ` <span class="text-zinc-500 font-normal">· ${esc(it.description)}</span>` : ''}</div>
                <div class="text-[11px] text-zinc-500 font-mono truncate mt-0.5">${esc(fmtDateDe(it.postingDate))} · ${esc(it.accountId)} ${esc(it.accountName)}${it.costCenterCode ? ` · ${esc(it.costCenterCode)}` : ''}</div>
              </div>
              <span class="font-mono text-xs tabular-nums text-zinc-100 shrink-0">${esc(eur(it.amount))}</span>
            </div>
          </button>`).join('')}
        </div>`
      : `<div class="overflow-x-auto max-h-[26rem] overflow-y-auto [scrollbar-width:thin]">
          <table class="w-full text-xs">
            <thead class="sticky top-0 bg-zinc-900/95 border-b border-zinc-800 text-zinc-500">
              <tr>
                <th class="text-left font-normal py-2 pr-2 whitespace-nowrap">Datum</th>
                <th class="text-left font-normal py-2 px-2">Empfänger / Text</th>
                <th class="text-left font-normal py-2 px-2 whitespace-nowrap">Konto</th>
                <th class="text-left font-normal py-2 px-2 whitespace-nowrap">Kostenstelle</th>
                <th class="text-right font-normal py-2 pl-2 whitespace-nowrap">Betrag</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-zinc-800/50">
              ${items.slice(0, 200).map(it => `<tr data-dd-open-doc="${esc(it.docId)}" class="hover:bg-zinc-800/45 cursor-pointer transition-colors">
                <td class="py-2 pr-2 font-mono text-zinc-400 whitespace-nowrap">${esc(fmtDateDe(it.postingDate))}</td>
                <td class="py-2 px-2 text-zinc-100 max-w-[220px] truncate">${esc(it.merchant)}${it.description ? ` <span class="text-zinc-500">· ${esc(it.description)}</span>` : ''}</td>
                <td class="py-2 px-2 text-zinc-300 whitespace-nowrap"><span class="font-mono text-zinc-500 mr-1">${esc(it.accountId)}</span>${esc(it.accountName)}</td>
                <td class="py-2 px-2 text-zinc-400 whitespace-nowrap">${it.costCenterName ? esc(it.costCenterName) : (it.costCenterCode ? esc(it.costCenterCode) : '–')}</td>
                <td class="py-2 pl-2 text-right font-mono tabular-nums text-zinc-100 whitespace-nowrap">${esc(eur(it.amount))}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>`;

    return `<div class="space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 flex-wrap">
          <h4 class="text-xs uppercase tracking-wider font-semibold text-zinc-400">Einzelposten (${items.length})</h4>
          ${filterChip}
        </div>
        <span class="text-xs font-mono tabular-nums text-zinc-300">Summe: <b>${esc(eur(sumItems))}</b></span>
      </div>
      ${listBody}
    </div>`;
  };

  const renderSummaryStrip = (row) => {
    if (!row) return '';
    return `<div class="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-zinc-800/80">
      <div class="min-w-0">
        <h3 class="text-sm sm:text-base font-semibold text-zinc-50 truncate">${row.code ? `<span class="font-mono text-xs text-zinc-500 mr-1.5">${esc(row.code)}</span>` : ''}${esc(row.name)}</h3>
        <p class="text-[11px] text-zinc-400 truncate">${row.parentName ? `KSt: ${esc(row.parentName)} · ` : ''}${row.count} Buchungen${row.lastBookingDate ? ` · Zuletzt ${esc(fmtDateDe(row.lastBookingDate))}` : ''}</p>
      </div>
      <div class="text-lg sm:text-xl font-mono tabular-nums font-semibold text-emerald-400 shrink-0">${esc(eur(row.totalAmount))}</div>
    </div>`;
  };

  // Mobile: 1-spaltig mit Sub-View Navigation (list -> categories -> items)
  if (isMobile) {
    if (mobileLevel === 'items' && selectedRow) {
      return `<div class="space-y-3">
        ${header}
        <button type="button" data-io-mob-back="categories" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-zinc-200 hover:bg-zinc-800">
          <span aria-hidden="true">←</span><span>${esc(selectedRow.name)}</span>
        </button>
        <section class="stash-card rounded-2xl p-3.5 space-y-3">
          ${renderSummaryStrip(selectedRow)}
          ${renderLineItemsPanel(selectedRow)}
        </section>
      </div>`;
    }
    if (mobileLevel === 'categories' && selectedRow) {
      return `<div class="space-y-3">
        ${header}
        <button type="button" data-io-mob-back="list" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-zinc-200 hover:bg-zinc-800">
          <span aria-hidden="true">←</span><span>Alle Innenaufträge</span>
        </button>
        <section class="stash-card rounded-2xl p-3.5 space-y-3">
          ${renderSummaryStrip(selectedRow)}
          <div class="flex items-center justify-between gap-2">
            <h4 class="text-xs uppercase tracking-wider font-semibold text-zinc-400">Kostenarten</h4>
            <button type="button" data-io-mob-show-items class="text-[11px] text-emerald-400 hover:text-emerald-300 underline">Alle Einzelposten (${selectedRow.lineItems?.length || 0}) →</button>
          </div>
          ${renderCategoriesPanel(selectedRow)}
        </section>
      </div>`;
    }
    return `<div class="space-y-3">
      ${header}
      <section class="stash-card rounded-2xl p-3.5 space-y-3">
        ${toolbarHtml}
        ${renderBarList()}
      </section>
    </div>`;
  }

  // Desktop: Zweispaltig (~45% links Liste, ~55% rechts permanentes Drilldown-Panel)
  return `<div class="space-y-4">
    ${header}
    <div class="grid grid-cols-12 gap-4 items-start">
      <section class="col-span-5 stash-card rounded-2xl p-4 space-y-3 min-w-0">
        ${toolbarHtml}
        ${renderBarList()}
      </section>
      <section class="col-span-7 stash-card rounded-2xl p-4 space-y-4 min-w-0">
        ${selectedRow
          ? `${renderSummaryStrip(selectedRow)}
             <div class="space-y-2">
               <div class="flex items-center justify-between gap-2">
                 <h4 class="text-xs uppercase tracking-wider font-semibold text-zinc-400">Kostenarten-Drilldown</h4>
                 <span class="text-[10px] text-zinc-500">Klick filtert Einzelposten</span>
               </div>
               ${renderCategoriesPanel(selectedRow)}
             </div>
             <div class="pt-3 border-t border-zinc-800/80">
               ${renderLineItemsPanel(selectedRow)}
             </div>`
          : '<p class="text-sm text-zinc-500 py-8 text-center">Bitte links einen Innenauftrag auswählen.</p>'}
      </section>
    </div>
  </div>`;
}

/** 4. Drilldown „Aufträge & Kostenstellen“ (Object Page: Gesamtkosten, Matrix Kostenart × Monat, Line Items). */
export function renderCostObjectDrilldown({ rows, mode, selectedId, breakdown, monthShort, hasCo }) {
  const isIO = mode !== 'cc';
  const list = (rows || []).filter(r => r.type === (isIO ? 'INTERNAL_ORDER' : 'COST_CENTER'));
  const selectedRow = list.find(r => r.id === selectedId) || list[0] || null;

  const modeToggle = `<div class="inline-flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-xs">
    <button type="button" data-lp-co-mode="io" class="px-2.5 py-1 rounded ${isIO ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Innenaufträge</button>
    <button type="button" data-lp-co-mode="cc" class="px-2.5 py-1 rounded ${!isIO ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Kostenstellen</button>
  </div>`;

  const header = renderSubpageHeader({
    title: selectedRow ? `${selectedRow.code ? selectedRow.code + ' · ' : ''}${selectedRow.name}` : (isIO ? 'Innenaufträge' : 'Kostenstellen'),
    subtitle: `${isIO ? 'Statistischer Innenauftrag' : 'Primäre Kostenstelle'} · Kostenarten-Matrix & Einzelposten (ohne Doppelzählung)`,
    rightHtml: modeToggle
  });

  if (!hasCo || !list.length) {
    return `<div class="space-y-4">${header}<div class="stash-card rounded-2xl p-6 text-center text-sm text-zinc-500">Keine aktiven ${isIO ? 'Innenaufträge' : 'Kostenstellen'} vorhanden.</div></div>`;
  }

  const picker = `<div class="flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:thin]">
    ${list.map(r => {
      const on = selectedRow && r.id === selectedRow.id;
      return `<button type="button" data-dd-co-pick="${esc(r.id)}" class="shrink-0 px-3 py-1.5 rounded-xl text-xs border transition-colors ${on ? 'stash-brand-grad font-semibold border-transparent' : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:border-zinc-700'}">${r.code ? esc(r.code) + ' · ' : ''}${esc(r.name)}</button>`;
    }).join('')}
  </div>`;

  const totalVal = safeNum(breakdown?.total);
  const periodVal = safeNum(breakdown?.periodTotal);
  const budgetVal = selectedRow?.budget != null ? safeNum(selectedRow.budget) : null;
  const diffVal = budgetVal != null ? budgetVal - safeNum(selectedRow?.ist) : null;
  const ratio = budgetVal ? safeNum(selectedRow?.ist) / budgetVal : null;

  const kpis = `<div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
    <div class="stash-card rounded-2xl p-4">
      <div class="text-[11px] uppercase tracking-wider text-zinc-500">Gesamtkosten (Ist)</div>
      <div class="text-2xl font-mono tabular-nums font-semibold text-zinc-50 mt-1">${esc(eur(totalVal))}</div>
      <div class="text-[11px] text-zinc-500 mt-0.5">${breakdown?.lineItems?.length || 0} Positionen${breakdown?.includedCount > 1 ? ` · inkl. ${breakdown.includedCount - 1} IA` : ''}</div>
    </div>
    <div class="stash-card rounded-2xl p-4">
      <div class="text-[11px] uppercase tracking-wider text-zinc-500">In gewählter Periode</div>
      <div class="text-2xl font-mono tabular-nums font-semibold text-sky-400 mt-1">${esc(eur(periodVal))}</div>
    </div>
    <div class="stash-card rounded-2xl p-4">
      <div class="text-[11px] uppercase tracking-wider text-zinc-500">Budget / Auslastung</div>
      ${budgetVal != null
        ? `<div class="text-2xl font-mono tabular-nums font-semibold mt-1 ${diffVal >= 0 ? 'text-emerald-400' : 'text-amber-400'}">${esc(eur(budgetVal))}</div>
           <div class="text-[11px] text-zinc-400 mt-0.5 font-mono">Rest: ${esc(eur(diffVal))} (${pct0(ratio)})</div>`
        : '<div class="text-lg font-medium text-zinc-500 mt-1.5">Kein Budget hinterlegt</div>'}
    </div>
  </div>`;

  const months = breakdown?.months || [];
  const matrix = breakdown?.matrix || [];
  const matrixHtml = matrix.length && months.length ? `<div class="overflow-x-auto">
    <table class="w-full text-xs">
      <thead>
        <tr class="text-zinc-500 border-b border-zinc-800">
          <th class="text-left font-normal py-2 pr-3 sticky left-0 bg-zinc-900/95">Kostenart</th>
          ${months.map(m => `<th class="text-right font-normal py-2 px-2 whitespace-nowrap">${esc(monthShort(m))} ${esc(m.slice(2, 4))}</th>`).join('')}
          <th class="text-right font-medium text-zinc-300 py-2 pl-3">Summe</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-zinc-800/50">
        ${matrix.map(row => `<tr>
          <td class="py-2 pr-3 sticky left-0 bg-zinc-900/95 whitespace-nowrap">
            <span class="inline-flex items-center gap-1.5">
              <i class="w-2 h-2 rounded-sm shrink-0" style="background-color:${row.cluster.color}"></i>
              <span class="font-mono text-zinc-500">${esc(row.accountId)}</span>
              <span class="text-zinc-200">${esc(row.accountName)}</span>
            </span>
          </td>
          ${months.map(m => {
            const v = safeNum(row.byMonth[m]);
            return `<td class="py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${Math.abs(v) < 0.005 ? 'text-zinc-600' : 'text-zinc-300'}">${Math.abs(v) < 0.005 ? '–' : esc(eur0(v))}</td>`;
          }).join('')}
          <td class="py-2 pl-3 text-right font-mono tabular-nums font-semibold text-zinc-100 whitespace-nowrap">${esc(eur(row.total))}</td>
        </tr>`).join('')}
      </tbody>
    </table>
  </div>` : '<p class="text-xs text-zinc-500 py-3">Keine Kostenbuchungen für dieses Kontierungselement vorhanden.</p>';

  const items = breakdown?.lineItems || [];
  const lineItemsHtml = items.length ? `<div class="divide-y divide-zinc-800/60">
    ${items.slice(0, 120).map(it => `<button type="button" data-dd-open-doc="${esc(it.docId)}" class="w-full flex items-center justify-between gap-3 py-2 px-2 hover:bg-zinc-800/50 rounded-lg text-left transition-colors">
      <div class="min-w-0">
        <div class="text-xs sm:text-sm text-zinc-100 truncate">${esc(it.merchant)}${it.description ? ` <span class="text-zinc-500 text-xs">· ${esc(it.description)}</span>` : ''}</div>
        <div class="text-[11px] text-zinc-500 font-mono truncate">${esc(it.postingDate)} · ${esc(it.accountId)} ${esc(it.accountName)}${it.accrualMonths > 1 ? ` · Abgr. ${it.accrualMonths}M` : ''}</div>
      </div>
      <span class="font-mono text-xs sm:text-sm tabular-nums text-zinc-200 shrink-0">${esc(eur(it.amount))}</span>
    </button>`).join('')}
  </div>` : '<p class="text-xs text-zinc-500 py-3">Keine Einzelposten gefunden.</p>';

  return `<div class="space-y-4">
    ${header}
    ${picker}
    ${kpis}
    <section class="stash-card rounded-2xl p-4">
      <h3 class="text-sm font-semibold text-zinc-100 mb-2">Matrix: Kostenart × Monat</h3>
      ${matrixHtml}
    </section>
    <section class="stash-card rounded-2xl p-4">
      <h3 class="text-sm font-semibold text-zinc-100 mb-2">Einzelposten (Line Items)</h3>
      ${lineItemsHtml}
    </section>
  </div>`;
}
