// dashboardLaunchpad.js – SAP Fiori-inspiriertes Launchpad (4 KPI-Preview-Kacheln + Exception-Tile Klärung).
// Alle Berechnungen kommen direkt aus report.js (window.FinReport). Kein Build-Step, reine ES-Module.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const eur0 = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const pct0 = n => (Number.isFinite(n) ? (n * 100).toLocaleString('de-DE', { maximumFractionDigits: 0 }) + ' %' : '–');
const safeNum = n => (Number.isFinite(Number(n)) ? Number(n) : 0);

const TILE_BASE = 'group text-left w-full flex flex-col justify-between bg-zinc-900/90 hover:bg-zinc-900 border border-zinc-800 hover:border-zinc-600/80 rounded-2xl p-4 transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-500/40';

/** 1. Kachel „Vermögensansicht“ (konsolidiert: Nettovermögen + Vormonats-Delta + Flow der Periode). */
export function renderWealthTile({ nwLabel, nwDisplay, nwPrev, cur, hasRealAssets, showTotalNw, nwSub, isMobile }) {
  const val = safeNum(nwDisplay);
  const delta = nwPrev != null && Number.isFinite(nwPrev) ? val - nwPrev : null;
  const deltaHtml = delta == null
    ? '<span class="text-[11px] text-zinc-500">kein Vormonatsvergleich</span>'
    : Math.abs(delta) < 0.005
      ? '<span class="text-[11px] text-zinc-400">± 0 € zum Vormonat</span>'
      : `<span class="text-[11px] font-medium ${delta > 0 ? 'text-emerald-400' : 'text-amber-400'}">${delta > 0 ? '▲' : '▼'} ${esc(eur0(Math.abs(delta)))}</span> <span class="text-[11px] text-zinc-500">vs. Vormonat</span>`;

  const net = safeNum(cur?.net);
  const inc = safeNum(cur?.income);
  const exp = safeNum(cur?.expense);
  const netSign = net > 0 ? '+' : (net < 0 ? '−' : '');

  const modeToggle = hasRealAssets ? `
    <div class="inline-flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-[10px]" data-lp-stop>
      <button type="button" data-nw-mode="liquid" class="px-2 py-0.5 rounded ${!showTotalNw ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Liquide</button>
      <button type="button" data-nw-mode="total" class="px-2 py-0.5 rounded ${showTotalNw ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Gesamt</button>
    </div>` : '';

  return `<div role="button" tabindex="0" data-lp-open="wealth" class="${TILE_BASE}">
    <div>
      <div class="flex items-start justify-between gap-2 mb-2">
        <div class="min-w-0">
          <div class="text-[11px] uppercase tracking-wider text-zinc-400 font-medium">${esc(nwLabel)}</div>
          <div class="text-[10px] text-zinc-500 truncate">${esc(nwSub)}</div>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          ${modeToggle}
          <span class="text-zinc-500 group-hover:text-emerald-400 text-sm transition-colors" aria-hidden="true">›</span>
        </div>
      </div>

      <div class="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 mt-1">
        <span class="${isMobile ? 'text-2xl' : 'text-3xl'} font-semibold tracking-tight font-mono tabular-nums ${val >= 0 ? 'text-zinc-50' : 'text-amber-400'}">${esc(eur(val))}</span>
        <span>${deltaHtml}</span>
      </div>
    </div>

    <div class="grid grid-cols-3 gap-2 pt-3 mt-4 border-t border-zinc-800/80">
      <div class="min-w-0">
        <div class="text-[10px] text-zinc-500 uppercase tracking-wide">Einnahmen</div>
        <div class="text-sm font-mono tabular-nums text-emerald-400 font-medium truncate">${esc(eur0(inc))}</div>
      </div>
      <div class="min-w-0">
        <div class="text-[10px] text-zinc-500 uppercase tracking-wide">Ausgaben</div>
        <div class="text-sm font-mono tabular-nums text-zinc-200 font-medium truncate">${esc(eur0(exp))}</div>
      </div>
      <div class="min-w-0">
        <div class="text-[10px] text-zinc-500 uppercase tracking-wide">Saldo</div>
        <div class="text-sm font-mono tabular-nums font-semibold truncate ${net >= 0 ? 'text-emerald-400' : 'text-amber-400'}">${netSign}${esc(eur0(Math.abs(net)))}</div>
      </div>
    </div>
  </div>`;
}

/** 2. Kachel „Deckungsbeitragsrechnung (DB)“ (4 horizontale Mini-Waterfall-Balken + % an Einnahmen). */
export function renderDbTile({ cur, rangeLabel }) {
  const inc = safeNum(cur?.income);
  const db1 = safeNum(cur?.cascade?.db1);
  const db2 = safeNum(cur?.cascade?.db2);
  const rest = safeNum(cur?.cascade?.rest);

  const rows = [
    { label: 'Einnahmen', val: inc, base: true, tone: 'emerald' },
    { label: 'DB I', hint: 'nach Fix', val: db1, tone: db1 >= 0 ? 'sky' : 'amber' },
    { label: 'DB II', hint: 'nach Var.', val: db2, tone: db2 >= 0 ? 'violet' : 'amber' },
    { label: 'Rest / DB III', hint: 'Überschuss', val: rest, tone: rest >= 0 ? 'emerald' : 'amber' }
  ];

  const maxAbs = Math.max(1, ...rows.map(r => Math.abs(r.val)));
  const colorMap = {
    emerald: 'bg-emerald-500',
    sky: 'bg-sky-400',
    violet: 'bg-violet-400',
    amber: 'bg-amber-400'
  };

  const barsHtml = rows.map(r => {
    const share = inc > 0 ? r.val / inc : null;
    const widthPct = Math.abs(r.val) < 0.005 ? 0 : Math.min(100, Math.max(3, (Math.abs(r.val) / maxAbs) * 100));
    const shareLabel = r.base ? (inc > 0 ? '100 %' : '–') : (share == null ? '–' : pct0(share));
    const isNeg = r.val < -0.005;
    return `<div class="space-y-1">
      <div class="flex items-baseline justify-between gap-2 text-xs">
        <span class="text-zinc-300 font-medium truncate">${esc(r.label)}${r.hint ? ` <span class="text-[10px] text-zinc-500 font-normal">${esc(r.hint)}</span>` : ''}</span>
        <span class="font-mono tabular-nums shrink-0 ${isNeg ? 'text-amber-400' : 'text-zinc-200'}">${esc(eur0(r.val))} <span class="text-[10px] text-zinc-500 ml-0.5">${esc(shareLabel)}</span></span>
      </div>
      <div class="h-2 w-full bg-zinc-950 rounded-full overflow-hidden border border-zinc-800/70">
        <div class="h-full rounded-full transition-all ${colorMap[r.tone] || 'bg-zinc-500'}" style="width:${widthPct.toFixed(1)}%"></div>
      </div>
    </div>`;
  }).join('');

  const emptyHint = inc === 0 && db1 === 0 && db2 === 0 && rest === 0
    ? '<p class="text-[11px] text-zinc-500 mt-2">Noch keine Buchungen im Zeitraum.</p>'
    : '';

  return `<div role="button" tabindex="0" data-lp-open="db" class="${TILE_BASE}">
    <div class="flex items-start justify-between gap-2 mb-3">
      <div class="min-w-0">
        <div class="text-[11px] uppercase tracking-wider text-zinc-400 font-medium">Deckungsbeitragsrechnung</div>
        <div class="text-[10px] text-zinc-500 truncate">${esc(rangeLabel || '')} · Stufen vs. Einnahmen</div>
      </div>
      <span class="text-zinc-500 group-hover:text-emerald-400 text-sm transition-colors shrink-0" aria-hidden="true">›</span>
    </div>
    <div class="space-y-2.5">${barsHtml}</div>
    ${emptyHint}
  </div>`;
}

/** 3. Kachel „Einnahmen & Ausgaben je Monat“ (aktueller Monat + Mini-Trend der letzten 3 Monate). */
export function renderMonthlyTile({ series, monthShort }) {
  const recent = (series || []).slice(-4);
  const current = recent.length ? recent[recent.length - 1] : null;
  const maxVal = Math.max(1, ...recent.map(s => Math.max(safeNum(s.income), safeNum(s.expense))));
  const hasData = recent.some(s => Math.abs(safeNum(s.income)) >= 0.005 || Math.abs(safeNum(s.expense)) >= 0.005);

  let chartHtml = '';
  if (!hasData || !current) {
    chartHtml = '<div class="h-24 flex items-center justify-center text-xs text-zinc-500 bg-zinc-950/60 rounded-xl border border-zinc-800/60">Keine Monatsdaten im Zeitraum</div>';
  } else {
    const W = 280, H = 96, pt = 6, pb = 18;
    const slotW = W / recent.length;
    const y = v => pt + (H - pt - pb) * (1 - Math.max(0, v) / maxVal);
    const bars = recent.map((s, idx) => {
      const isCur = idx === recent.length - 1;
      const cx = idx * slotW + slotW / 2;
      const bw = isCur ? Math.min(18, slotW * 0.28) : Math.min(10, slotW * 0.19);
      const op = isCur ? 1 : 0.45;
      const incH = Math.max(s.income > 0 ? 2 : 0, H - pb - y(s.income));
      const expH = Math.max(s.expense > 0 ? 2 : 0, H - pb - y(s.expense));
      return `<g opacity="${op}">
        <rect x="${(cx - bw - 1.5).toFixed(1)}" y="${(H - pb - incH).toFixed(1)}" width="${bw.toFixed(1)}" height="${incH.toFixed(1)}" rx="2" fill="#10b981"/>
        <rect x="${(cx + 1.5).toFixed(1)}" y="${(H - pb - expH).toFixed(1)}" width="${bw.toFixed(1)}" height="${expH.toFixed(1)}" rx="2" fill="#71717a"/>
        <text x="${cx.toFixed(1)}" y="${H - 4}" text-anchor="middle" font-size="${isCur ? '10' : '9'}" font-weight="${isCur ? '600' : '400'}" fill="${isCur ? '#e4e4e7' : '#71717a'}">${esc(monthShort(s.month))}</text>
      </g>`;
    }).join('');
    chartHtml = `<svg viewBox="0 0 ${W} ${H}" class="w-full h-24 overflow-visible" aria-hidden="true">
      <line x1="0" y1="${H - pb}" x2="${W}" y2="${H - pb}" stroke="var(--border)" stroke-width="1"/>
      ${bars}
    </svg>`;
  }

  const curInc = safeNum(current?.income);
  const curExp = safeNum(current?.expense);
  const curNet = safeNum(current?.net);
  const netSign = curNet > 0 ? '+' : (curNet < 0 ? '−' : '');

  return `<div role="button" tabindex="0" data-lp-open="monthly" class="${TILE_BASE}">
    <div class="flex items-start justify-between gap-2 mb-2">
      <div class="min-w-0">
        <div class="text-[11px] uppercase tracking-wider text-zinc-400 font-medium">Einnahmen &amp; Ausgaben</div>
        <div class="text-[10px] text-zinc-500 truncate">Aktueller Monat + 3M-Trend</div>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <span class="flex items-center gap-1 text-[10px] text-zinc-400"><i class="inline-block w-2 h-2 rounded-sm bg-emerald-500"></i>Ein</span>
        <span class="flex items-center gap-1 text-[10px] text-zinc-400"><i class="inline-block w-2 h-2 rounded-sm bg-zinc-500"></i>Aus</span>
        <span class="text-zinc-500 group-hover:text-emerald-400 text-sm transition-colors" aria-hidden="true">›</span>
      </div>
    </div>

    <div class="my-1">${chartHtml}</div>

    <div class="flex items-center justify-between gap-2 pt-2.5 mt-2 border-t border-zinc-800/80 text-xs font-mono tabular-nums">
      <span class="text-emerald-400">+${esc(eur0(curInc))}</span>
      <span class="text-zinc-400">−${esc(eur0(curExp))}</span>
      <span class="font-semibold ${curNet >= 0 ? 'text-emerald-400' : 'text-amber-400'}">${netSign}${esc(eur0(Math.abs(curNet)))}</span>
    </div>
  </div>`;
}

/** 4. Kachel „Aufträge & Kostenstellen“ (Stacked Bar Micro Chart nach Kostenarten-Clustern). */
export function renderCostObjectsTile({ rows, mode, clusters, hasCo, buildClusters }) {
  const isIO = mode !== 'cc';
  const filtered = (rows || [])
    .filter(r => r.type === (isIO ? 'INTERNAL_ORDER' : 'COST_CENTER'))
    .map(r => ({
      ...r,
      displayVal: safeNum(isIO ? (r.istPeriod > 0 ? r.istPeriod : r.ist) : r.istPeriod),
      segs: buildClusters(r)
    }))
    .filter(r => r.displayVal > 0.005)
    .sort((a, b) => b.displayVal - a.displayVal)
    .slice(0, 5);

  const maxVal = Math.max(1, ...filtered.map(r => r.displayVal));
  const usedClusterIds = new Set();
  filtered.forEach(r => r.segs.forEach(s => usedClusterIds.add(s.id)));

  let bodyHtml = '';
  if (!hasCo) {
    bodyHtml = '<div class="py-6 text-center text-xs text-zinc-500">CO-Modul nicht aktiviert.</div>';
  } else if (!filtered.length) {
    bodyHtml = `<div class="py-6 text-center text-xs text-zinc-500">Keine bebuchten ${isIO ? 'Innenaufträge' : 'Kostenstellen'} im Zeitraum.</div>`;
  } else {
    bodyHtml = `<div class="space-y-2">
      ${filtered.map(r => {
        const segSum = r.segs.reduce((s, x) => s + x.amount, 0) || r.displayVal || 1;
        const barTotalW = Math.min(100, Math.max(4, (r.displayVal / maxVal) * 100));
        const segments = r.segs.map(s => {
          const w = (s.amount / segSum) * 100;
          return `<div style="width:${w.toFixed(1)}%;background-color:${s.color}" title="${esc(s.label)}: ${esc(eur(s.amount))}" class="h-full first:rounded-l-full last:rounded-r-full"></div>`;
        }).join('');
        return `<button type="button" data-lp-co-id="${esc(r.id)}" data-lp-stop class="w-full text-left rounded-lg hover:bg-zinc-800/50 px-1.5 py-1 -mx-1.5 transition-colors">
          <div class="flex items-baseline justify-between gap-2 text-xs mb-1">
            <span class="truncate text-zinc-200 font-medium">${isIO && r.code ? `<span class="font-mono text-[10px] text-zinc-500 mr-1">${esc(r.code)}</span>` : ''}${esc(r.name)}</span>
            <span class="font-mono text-[11px] text-zinc-300 tabular-nums shrink-0">${esc(eur0(r.displayVal))}</span>
          </div>
          <div class="h-2 w-full bg-zinc-950 rounded-full overflow-hidden border border-zinc-800/70">
            <div class="h-full flex" style="width:${barTotalW.toFixed(1)}%">${segments}</div>
          </div>
        </button>`;
      }).join('')}
    </div>`;
  }

  const legend = (clusters || []).filter(c => usedClusterIds.has(c.id));
  const legendHtml = legend.length ? `
    <div class="flex flex-wrap gap-x-2.5 gap-y-1 pt-2.5 mt-3 border-t border-zinc-800/80 text-[10px] text-zinc-400">
      ${legend.map(c => `<span class="inline-flex items-center gap-1"><i class="w-2 h-2 rounded-sm shrink-0" style="background-color:${c.color}"></i>${esc(c.label)}</span>`).join('')}
    </div>` : '';

  return `<div role="button" tabindex="0" data-lp-open="cost_objects" class="${TILE_BASE}">
    <div>
      <div class="flex items-start justify-between gap-2 mb-3">
        <div class="min-w-0">
          <div class="text-[11px] uppercase tracking-wider text-zinc-400 font-medium">${isIO ? 'Innenaufträge' : 'Kostenstellen'}</div>
          <div class="text-[10px] text-zinc-500 truncate">Top ${filtered.length || 5} · ohne Doppelzählung</div>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <div class="inline-flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-[10px]" data-lp-stop>
            <button type="button" data-lp-co-mode="io" class="px-2 py-0.5 rounded ${isIO ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Aufträge</button>
            <button type="button" data-lp-co-mode="cc" class="px-2 py-0.5 rounded ${!isIO ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">KSt</button>
          </div>
          <span class="text-zinc-500 group-hover:text-emerald-400 text-sm transition-colors" aria-hidden="true">›</span>
        </div>
      </div>
      ${bodyHtml}
    </div>
    ${legendHtml}
  </div>`;
}

/** 5. Optionale Action/Exception-Tile „Klärung“ (leuchtet nur bei Bestand > 0 in amber). */
export function renderClearingTile({ clearing4990, ember1900 }) {
  const c4990 = safeNum(clearing4990?.count);
  const s4990 = safeNum(clearing4990?.sum);
  const c1900 = safeNum(ember1900?.count);
  const s1900 = safeNum(ember1900?.sum);
  const totalOpen = c4990 + c1900;
  const isAlert = totalOpen > 0;

  if (!isAlert) {
    return `<div class="flex items-center justify-between gap-3 bg-zinc-900/60 border border-zinc-800/80 rounded-2xl px-4 py-2.5 text-xs text-zinc-400">
      <div class="flex items-center gap-2">
        <span class="inline-block w-2 h-2 rounded-full bg-emerald-500"></span>
        <span>Klärung: <b class="text-zinc-200">0 offene Posten</b> (Konto 4990 &amp; 1900 ausgeglichen)</span>
      </div>
      <button type="button" data-lp-clearing class="text-zinc-400 hover:text-emerald-400 whitespace-nowrap">Journal ›</button>
    </div>`;
  }

  return `<button type="button" data-lp-clearing class="w-full text-left flex flex-wrap items-center justify-between gap-3 bg-amber-500/10 hover:bg-amber-500/15 border border-amber-500/40 rounded-2xl px-4 py-3 transition-colors">
    <div class="flex items-center gap-3 min-w-0">
      <div class="w-8 h-8 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-300 font-semibold text-sm shrink-0">${totalOpen}</div>
      <div class="min-w-0">
        <div class="text-sm font-medium text-amber-200">Offene Klärungsposten</div>
        <div class="text-xs text-amber-300/80 truncate">
          ${c4990 ? `4990 Klärungskonto: ${c4990} Beleg${c4990 === 1 ? '' : 'e'} (${esc(eur(s4990))})` : ''}
          ${c4990 && c1900 ? ' · ' : ''}
          ${c1900 ? `1900 Ember-Bons: ${c1900} Beleg${c1900 === 1 ? '' : 'e'} (${esc(eur(s1900))})` : ''}
        </div>
      </div>
    </div>
    <span class="text-xs font-semibold text-amber-300 underline shrink-0">Jetzt klären →</span>
  </button>`;
}

/** Dezente Schnellzugriff-Leiste auf die bestehenden Detail-Sektionen (Gehalt, Kostenarten, Händler, TCO, Export). */
export function renderMoreBar({ items }) {
  return `<div class="pt-1">
    <div class="text-[11px] uppercase tracking-wider text-zinc-500 font-medium mb-2 px-0.5">Weitere Auswertungen</div>
    <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
      ${(items || []).map(it => `<button type="button" data-lp-more="${esc(it.id)}" class="flex items-center justify-between gap-2 bg-zinc-900/70 hover:bg-zinc-900 border border-zinc-800 hover:border-zinc-700 rounded-xl px-3 py-2.5 text-left transition-colors">
        <span class="text-xs font-medium text-zinc-300 truncate">${esc(it.label)}</span>
        <span class="text-zinc-500 text-xs shrink-0">›</span>
      </button>`).join('')}
    </div>
  </div>`;
}
