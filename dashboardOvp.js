// dashboardOvp.js – Dichte, anpassbare SAP Fiori Overview Page (OVP) für Desktop (4–5 Spalten Masonry) & Mobile (1 Spalte).
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const eur0 = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const pct0 = n => (Number.isFinite(n) ? (n * 100).toLocaleString('de-DE', { maximumFractionDigits: 0 }) + '%' : '–');
const safeNum = n => (Number.isFinite(Number(n)) ? Number(n) : 0);

const LIQUID_ACCOUNT_IDS = new Set(['1010', '1020', '1110', '1120', '1200', '2110']);
const CO2_SECTORS = [
  { id: 'mobility',    label: 'Mobilität',        color: '#38bdf8' },
  { id: 'housing',     label: 'Wohnen & Energie', color: '#f59e0b' },
  { id: 'nutrition',   label: 'Ernährung',        color: '#10b981' },
  { id: 'consumption', label: 'Konsum',           color: '#a78bfa' }
];
const fmtCo2 = kg => Math.abs(Number(kg || 0)) >= 1000
  ? `${(Number(kg) / 1000).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} t`
  : `${Number(kg || 0).toLocaleString('de-DE', { maximumFractionDigits: 0 })} kg`;

function wrapOvpCard({ id, title, badge = '', headerExtra = '', bodyHtml, footerHtml = '', openTarget = '', editMode = false, isMobile = false, alertStyle = false }) {
  const borderCls = editMode
    ? 'border-dashed border-emerald-500/50 bg-zinc-900/95'
    : alertStyle
      ? 'border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/15'
      : 'border-zinc-800 hover:border-zinc-600/90 bg-zinc-900/90 hover:bg-zinc-900';

  const handleVisibleCls = editMode
    ? 'opacity-100 text-emerald-400 hover:text-emerald-300'
    : (isMobile ? 'hidden' : 'opacity-40 group-hover/ovp:opacity-100 text-zinc-500 hover:text-zinc-200');

  const hideBtn = editMode
    ? `<button type="button" data-ovp-hide="${esc(id)}" data-lp-stop title="Karte ausblenden" aria-label="Karte ausblenden" class="w-5 h-5 inline-flex items-center justify-center rounded bg-zinc-950/90 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 hover:text-white text-xs shrink-0">×</button>`
    : '';

  const dragHandle = `<button type="button" data-ovp-handle="${esc(id)}" data-lp-stop title="Zum Umsortieren ziehen" aria-label="Zum Umsortieren ziehen" style="touch-action:none" class="${handleVisibleCls} w-5 h-5 inline-flex items-center justify-center rounded hover:bg-zinc-800/80 cursor-grab active:cursor-grabbing text-xs leading-none transition-opacity shrink-0">⋮⋮</button>`;

  const navAttr = (!editMode && openTarget) ? `role="button" tabindex="0" data-ovp-open="${esc(openTarget)}"` : '';
  const cursorCls = (!editMode && openTarget) ? 'cursor-pointer' : '';

  return `<article data-ovp-card="${esc(id)}" ${navAttr} class="ovp-card group/ovp rounded-2xl border transition-colors select-none ${borderCls} ${cursorCls} focus:outline-none focus:ring-2 focus:ring-emerald-500/40">
    <div class="flex items-center justify-between gap-1.5 mb-2 min-h-[22px]">
      <div class="flex items-center gap-1 min-w-0">
        ${dragHandle}
        <h3 class="text-[11px] uppercase tracking-wider font-semibold ${alertStyle ? 'text-amber-200' : 'text-zinc-400'} truncate">${esc(title)}</h3>
      </div>
      <div class="flex items-center gap-1 shrink-0">
        ${headerExtra}
        ${badge ? `<span class="text-[10px] font-mono text-zinc-500 bg-zinc-950/80 border border-zinc-800 rounded px-1.5 py-0.5 whitespace-nowrap">${esc(badge)}</span>` : ''}
        ${hideBtn}
        ${!editMode && openTarget ? `<span class="text-zinc-500 group-hover/ovp:text-emerald-400 text-xs transition-colors" aria-hidden="true">›</span>` : ''}
      </div>
    </div>
    <div class="min-w-0">${bodyHtml}</div>
    ${footerHtml ? `<div class="pt-2 mt-2 border-t border-zinc-800/70">${footerHtml}</div>` : ''}
  </article>`;
}

/** Erzeugt ein kompaktes Karten-HTML für die gegebene cardId. */
export function renderOvpCard(cardId, ctx) {
  const { isMobile, editMode, range, cur, avg6, nwLabel, nwDisplay, nwPrev, nwBuckets, hasRealAssets, showTotalNw, series, monthShort, clearing, emberClearing, topClearingItems, coRep, lpCoMode, hasCo, buildClusters, carbonSummary, hasCarbon, bal, map, equipmentTco, hasEquipmentTco, hideSal, docsCount } = ctx;
  const limit = isMobile ? 3 : 5;

  switch (cardId) {
    case 'net-worth': {
      const val = safeNum(nwDisplay);
      const delta = nwPrev != null && Number.isFinite(nwPrev) ? val - nwPrev : null;
      const deltaHtml = delta == null
        ? '<span class="text-[10px] text-zinc-500">kein Vormonat</span>'
        : Math.abs(delta) < 0.005
          ? '<span class="text-[10px] text-zinc-400">± 0 €</span>'
          : `<span class="text-[10px] font-medium ${delta > 0 ? 'text-emerald-400' : 'text-amber-400'}">${delta > 0 ? '▲' : '▼'} ${esc(eur0(Math.abs(delta)))}</span> <span class="text-[10px] text-zinc-500">vs. VM</span>`;
      const inc = safeNum(cur?.income), exp = safeNum(cur?.expense), net = safeNum(cur?.net);
      const netSign = net > 0 ? '+' : (net < 0 ? '−' : '');
      const savingsRate = inc > 0 ? net / inc : null;
      const toggle = hasRealAssets ? `<div class="inline-flex bg-zinc-950 p-0.5 rounded border border-zinc-800 text-[10px]" data-lp-stop>
        <button type="button" data-nw-mode="liquid" class="px-1.5 py-0.5 rounded ${!showTotalNw ? 'stash-brand-grad font-semibold' : 'text-zinc-400'}">Liq.</button>
        <button type="button" data-nw-mode="total" class="px-1.5 py-0.5 rounded ${showTotalNw ? 'stash-brand-grad font-semibold' : 'text-zinc-400'}">Ges.</button>
      </div>` : '';
      const b = nwBuckets || { liquid1000: 0, depot1100: 0, assets1500: 0, debt2100: 0 };
      const structItems = [
        { label: '1000 Liq.', val: b.liquid1000, color: '#10b981' },
        { label: '1100 Dep.', val: b.depot1100,  color: '#38bdf8' },
        ...(b.assets1500 > 0 ? [{ label: '1500 Sach.', val: b.assets1500, color: '#a78bfa' }] : []),
        ...(b.debt2100 > 0 ? [{ label: '2100 Sch.', val: b.debt2100, color: '#f59e0b' }] : [])
      ].filter(x => x.val > 0.005);
      const structSum = structItems.reduce((s, x) => s + x.val, 0) || 1;
      const structBarHtml = structItems.length ? `<div class="mt-2 space-y-1">
        <div class="ovp-bar-track-lg flex">${structItems.map(x => `<div style="width:${((x.val / structSum) * 100).toFixed(1)}%;background-color:${x.color}" title="${esc(x.label)}: ${esc(eur0(x.val))}" class="h-full"></div>`).join('')}</div>
        <div class="flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] text-zinc-400 font-mono tabular-nums">
          ${structItems.map(x => `<span class="inline-flex items-center gap-1"><i class="w-1.5 h-1.5 rounded-full inline-block" style="background-color:${x.color}"></i>${esc(x.label)}</span>`).join('')}
        </div>
      </div>` : '';
      return wrapOvpCard({
        id: cardId, title: nwLabel, headerExtra: toggle, openTarget: 'wealth', editMode, isMobile,
        bodyHtml: `<div class="flex flex-wrap items-baseline justify-between gap-2">
          <div class="text-2xl font-semibold tracking-tight font-mono tabular-nums ${val >= 0 ? 'text-zinc-50' : 'text-amber-400'}">${esc(eur(val))}</div>
          <div>${deltaHtml}</div>
        </div>${structBarHtml}`,
        footerHtml: `<div class="space-y-1 text-[11px]">
          <div class="flex justify-between gap-2"><span class="text-zinc-500">Einnahmen</span><span class="font-mono tabular-nums text-emerald-400">${esc(eur0(inc))}</span></div>
          <div class="flex justify-between gap-2"><span class="text-zinc-500">Ausgaben</span><span class="font-mono tabular-nums text-zinc-200">${esc(eur0(exp))}</span></div>
          <div class="flex justify-between gap-2 font-semibold"><span class="text-zinc-400">Saldo${savingsRate != null ? ` <span class="font-normal text-zinc-500">(${esc(pct0(savingsRate))})</span>` : ''}</span><span class="font-mono tabular-nums ${net >= 0 ? 'text-emerald-400' : 'text-amber-400'}">${netSign}${esc(eur0(Math.abs(net)))}</span></div>
        </div>`
      });
    }

    case 'contribution-margin': {
      const inc = safeNum(cur?.income), db1 = safeNum(cur?.cascade?.db1), db2 = safeNum(cur?.cascade?.db2), rest = safeNum(cur?.cascade?.rest);
      const hasAvg = avg6 && avg6.monthsUsed > 0;
      const rows = [
        { label: 'Einnahmen', val: inc, avg: hasAvg ? safeNum(avg6.income) : null, base: true, cls: 'bg-emerald-500' },
        { label: 'DB I (Fix)', val: db1, avg: hasAvg ? safeNum(avg6.cascade?.db1) : null, cls: db1 >= 0 ? 'bg-sky-400' : 'bg-amber-400' },
        { label: 'DB II (Var.)', val: db2, avg: hasAvg ? safeNum(avg6.cascade?.db2) : null, cls: db2 >= 0 ? 'bg-violet-400' : 'bg-amber-400' },
        { label: 'Rest / DB III', val: rest, avg: hasAvg ? safeNum(avg6.cascade?.rest) : null, cls: rest >= 0 ? 'bg-emerald-400' : 'bg-amber-400' }
      ];
      const maxAbs = Math.max(1, ...rows.map(r => Math.max(Math.abs(r.val), r.avg != null ? Math.abs(r.avg) : 0)));
      const bodyHtml = `<div class="space-y-1.5">${rows.map(r => {
        const share = inc > 0 ? r.val / inc : null;
        const w = Math.abs(r.val) < 0.005 ? 0 : Math.min(100, Math.max(3, (Math.abs(r.val) / maxAbs) * 100));
        const markerLeft = r.avg != null && Math.abs(r.avg) >= 0.005 ? Math.min(98, Math.max(2, (Math.abs(r.avg) / maxAbs) * 100)) : null;
        const avgDiff = r.avg != null ? r.val - r.avg : null;
        const avgTip = r.avg != null ? `6M-Ø: ${eur0(r.avg)}` : '';
        return `<div class="space-y-0.5" title="${esc(avgTip)}">
          <div class="flex justify-between gap-2 text-[11px]">
            <span class="text-zinc-300 truncate">${esc(r.label)}</span>
            <span class="font-mono tabular-nums shrink-0 ${r.val < -0.005 ? 'text-amber-400' : 'text-zinc-200'}">${esc(eur0(r.val))} <span class="text-zinc-500">${r.base ? (inc > 0 ? '100%' : '–') : pct0(share)}</span></span>
          </div>
          <div class="ovp-bar-track">
            <div class="h-full rounded-full ${r.cls}" style="width:${w.toFixed(1)}%"></div>
            ${markerLeft != null ? `<span class="ovp-bar-marker" style="left:${markerLeft.toFixed(1)}%" title="${esc(avgTip)}"></span>` : ''}
          </div>
          ${!isMobile && avgDiff != null ? `<div class="flex justify-between text-[9px] text-zinc-500 font-mono tabular-nums leading-none">
            <span>Ø6M: ${esc(eur0(r.avg))}</span>
            <span class="${avgDiff >= 0 ? 'text-emerald-400/90' : 'text-amber-400/90'}">${avgDiff >= 0 ? '+' : '−'}${esc(eur0(Math.abs(avgDiff)))}</span>
          </div>` : ''}
        </div>`;
      }).join('')}</div>`;
      return wrapOvpCard({ id: cardId, title: 'Deckungsbeitrag', badge: hasAvg ? `Ø ${avg6.monthsUsed}M` : (range?.label || ''), openTarget: 'db', editMode, isMobile, bodyHtml });
    }

    case 'monthly-flow': {
      const recent = (series || []).slice(isMobile ? -4 : -6);
      const current = recent.length ? recent[recent.length - 1] : null;
      const maxVal = Math.max(1, ...recent.map(s => Math.max(safeNum(s.income), safeNum(s.expense))));
      const activeExp = recent.filter(s => safeNum(s.expense) > 0);
      const avgExp = activeExp.length ? activeExp.reduce((s, r) => s + safeNum(r.expense), 0) / activeExp.length : 0;
      const hasData = recent.some(s => Math.abs(safeNum(s.income)) >= 0.005 || Math.abs(safeNum(s.expense)) >= 0.005);

      let chartHtml = '<div class="ovp-chart-box items-center justify-center text-xs text-zinc-500">Keine Monatsdaten</div>';
      if (hasData && current) {
        const W = 280, H = 126, pt = 10, pb = 18;
        const slotW = W / recent.length;
        const y = v => pt + (H - pt - pb) * (1 - Math.max(0, v) / maxVal);
        const minNet = Math.min(0, ...recent.map(s => safeNum(s.net)));
        const maxNet = Math.max(maxVal * 0.45, ...recent.map(s => safeNum(s.net)));
        const netSpan = Math.max(1, maxNet - minNet);
        const yNet = v => pt + (H - pt - pb) * (1 - (v - minNet) / netSpan);
        const avgY = y(avgExp);
        const netPts = recent.map((s, idx) => `${(idx * slotW + slotW / 2).toFixed(1)},${yNet(safeNum(s.net)).toFixed(1)}`).join(' ');
        chartHtml = `<div class="ovp-chart-box"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMax meet" aria-hidden="true">
          <line x1="0" y1="${H - pb}" x2="${W}" y2="${H - pb}" stroke="var(--border)" stroke-width="1"/>
          ${avgExp > 0 ? `<line x1="0" y1="${avgY.toFixed(1)}" x2="${W}" y2="${avgY.toFixed(1)}" stroke="#71717a" stroke-width="1" stroke-dasharray="3 3" opacity="0.5"/>` : ''}
          ${recent.map((s, idx) => {
            const isCur = idx === recent.length - 1;
            const cx = idx * slotW + slotW / 2;
            const bw = recent.length <= 4 ? (isCur ? 14 : 9) : (isCur ? 10 : 7);
            const incH = Math.max(s.income > 0 ? 2 : 0, H - pb - y(s.income));
            const expH = Math.max(s.expense > 0 ? 2 : 0, H - pb - y(s.expense));
            return `<g opacity="${isCur ? 1 : 0.6}">
              <rect x="${(cx - bw - 1).toFixed(1)}" y="${(H - pb - incH).toFixed(1)}" width="${bw}" height="${incH.toFixed(1)}" rx="2" fill="#10b981"/>
              <rect x="${(cx + 1).toFixed(1)}" y="${(H - pb - expH).toFixed(1)}" width="${bw}" height="${expH.toFixed(1)}" rx="2" fill="#71717a"/>
              <text x="${cx.toFixed(1)}" y="${H - 4}" text-anchor="middle" font-size="9" font-weight="${isCur ? '700' : '400'}" fill="${isCur ? '#f4f4f5' : '#71717a'}">${esc(monthShort(s.month))}</text>
            </g>`;
          }).join('')}
          <polyline fill="none" stroke="#38bdf8" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" points="${netPts}" opacity="0.92"/>
          ${recent.map((s, idx) => {
            const cx = idx * slotW + slotW / 2;
            const ny = yNet(safeNum(s.net));
            const isCur = idx === recent.length - 1;
            return `<circle cx="${cx.toFixed(1)}" cy="${ny.toFixed(1)}" r="${isCur ? '3' : '2'}" fill="${safeNum(s.net) >= 0 ? '#38bdf8' : '#f59e0b'}" stroke="#09090b" stroke-width="1"/>`;
          }).join('')}
        </svg></div>`;
      }
      const net = safeNum(current?.net);
      return wrapOvpCard({
        id: cardId, title: 'Einnahmen & Ausgaben', badge: isMobile ? '4M' : '6M · Ø', openTarget: 'monthly', editMode, isMobile,
        bodyHtml: chartHtml,
        footerHtml: `<div class="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
          <span class="flex items-center gap-1 text-emerald-400"><i class="w-2 h-2 rounded-sm bg-emerald-500 inline-block"></i>${esc(eur0(current?.income))}</span>
          <span class="flex items-center gap-1 text-zinc-400"><i class="w-2 h-2 rounded-sm bg-zinc-500 inline-block"></i>${esc(eur0(current?.expense))}</span>
          <span class="font-semibold ${net >= 0 ? 'text-emerald-400' : 'text-amber-400'}">${net > 0 ? '+' : ''}${esc(eur0(net))}</span>
        </div>`
      });
    }

    case 'clearing': {
      const c4990 = safeNum(clearing?.count), s4990 = safeNum(clearing?.sum);
      const c1900 = safeNum(emberClearing?.count), s1900 = safeNum(emberClearing?.sum);
      const totalOpen = c4990 + c1900;
      const isAlert = totalOpen > 0;
      const topList = (topClearingItems || []).slice(0, isMobile ? 2 : 3);
      const topHtml = topList.length ? `<div class="mt-2 pt-2 border-t border-amber-500/20 space-y-1">
        ${topList.map(it => `<div class="flex items-center justify-between gap-2 text-[10px] text-amber-100/85">
          <span class="truncate">${it.date ? `<span class="font-mono text-amber-300/70 mr-1">${esc(it.date)}</span>` : ''}${esc(it.label)}</span>
          <span class="font-mono tabular-nums shrink-0">${esc(eur0(it.amount))}</span>
        </div>`).join('')}
      </div>` : '';

      return wrapOvpCard({
        id: cardId, title: 'Klärungsposten', badge: isAlert ? `${totalOpen} offen` : 'OK',
        openTarget: 'clearing', editMode, isMobile, alertStyle: isAlert,
        bodyHtml: isAlert
          ? `<div class="flex items-baseline justify-between gap-2">
               <div class="text-2xl font-mono font-semibold text-amber-300 tabular-nums leading-none">${totalOpen}</div>
               <div class="text-[10px] text-amber-200/85 text-right font-mono tabular-nums leading-snug">
                 ${c4990 ? `<div>4990: ${c4990}× (${esc(eur0(s4990))})</div>` : ''}
                 ${c1900 ? `<div>1900: ${c1900}× (${esc(eur0(s1900))})</div>` : ''}
               </div>
             </div>
             ${topHtml}`
          : `<div class="flex items-center gap-2 py-1 text-xs text-zinc-300"><span class="w-2 h-2 rounded-full bg-emerald-500"></span>Alles geklärt (4990 &amp; 1900 = 0)</div>`,
        footerHtml: `<span class="text-[11px] font-medium ${isAlert ? 'text-amber-300' : 'text-zinc-400'}">${isAlert ? 'Jetzt klären →' : 'Zum Journal →'}</span>`
      });
    }

    case 'orders-costcenters': {
      const isIO = lpCoMode !== 'cc';
      const filtered = (coRep?.rows || [])
        .filter(r => r.type === (isIO ? 'INTERNAL_ORDER' : 'COST_CENTER'))
        .map(r => ({ ...r, displayVal: safeNum(isIO ? (r.istPeriod > 0 ? r.istPeriod : r.ist) : r.istPeriod), segs: buildClusters(r) }))
        .filter(r => r.displayVal > 0.005)
        .sort((a, b) => isIO
          ? (String(b.lastBookingDate || '').localeCompare(String(a.lastBookingDate || '')) || (b.displayVal - a.displayVal))
          : (b.displayVal - a.displayVal))
        .slice(0, isIO ? 5 : limit);
      const maxVal = Math.max(1, ...filtered.map(r => r.displayVal));
      const toggle = `<div class="inline-flex bg-zinc-950 p-0.5 rounded border border-zinc-800 text-[10px]" data-lp-stop>
        <button type="button" data-lp-co-mode="io" class="px-1.5 py-0.5 rounded ${isIO ? 'stash-brand-grad font-semibold' : 'text-zinc-400'}">IA</button>
        <button type="button" data-lp-co-mode="cc" class="px-1.5 py-0.5 rounded ${!isIO ? 'stash-brand-grad font-semibold' : 'text-zinc-400'}">KSt</button>
      </div>`;
      const bodyHtml = !hasCo
        ? '<p class="text-xs text-zinc-500 py-2">CO-Modul nicht aktiv.</p>'
        : !filtered.length
          ? `<p class="text-xs text-zinc-500 py-2">Keine bebuchten ${isIO ? 'Aufträge' : 'Kostenstellen'}.</p>`
          : `<div class="space-y-2">${filtered.map(r => {
              const segSum = r.segs.reduce((s, x) => s + x.amount, 0) || r.displayVal || 1;
              const barW = Math.min(100, Math.max(4, (r.displayVal / maxVal) * 100));
              const segs = r.segs.map(s => `<div style="width:${((s.amount / segSum) * 100).toFixed(1)}%;background-color:${s.color}" title="${esc(s.label)}: ${esc(eur(s.amount))}" class="h-full first:rounded-l-full last:rounded-r-full"></div>`).join('');
              const topSeg = r.segs[0];
              const hasBudget = r.budget != null && safeNum(r.budget) > 0;
              const budRatio = hasBudget ? safeNum(r.ist) / safeNum(r.budget) : null;
              const budBadge = hasBudget
                ? `<span class="text-[9px] font-mono px-1 rounded ${budRatio > 1 ? 'bg-red-500/20 text-red-300' : budRatio > 0.8 ? 'bg-amber-500/20 text-amber-300' : 'bg-emerald-500/20 text-emerald-300'}" title="Budget: ${esc(eur0(r.budget))}">${esc(pct0(budRatio))} B</span>`
                : '';
              return `<button type="button" data-lp-co-id="${esc(r.id)}" data-lp-stop class="w-full text-left hover:bg-zinc-800/40 rounded px-1 -mx-1 py-0.5 transition-colors">
                <div class="flex justify-between gap-2 text-[11px] mb-0.5">
                  <span class="text-zinc-200 truncate flex items-center gap-1 min-w-0"><span class="truncate">${esc(r.name)}</span>${budBadge}</span>
                  <span class="font-mono text-zinc-300 tabular-nums shrink-0">${esc(eur0(r.displayVal))}</span>
                </div>
                <div class="ovp-bar-track-lg"><div class="h-full flex" style="width:${barW.toFixed(1)}%">${segs}</div></div>
                ${!isMobile && (topSeg || r.count) ? `<div class="flex items-center justify-between text-[10px] text-zinc-500 mt-0.5"><span class="truncate">${esc(topSeg?.label || '')}${topSeg ? ` ${esc(pct0(topSeg.amount / segSum))}` : ''}</span><span class="font-mono shrink-0">${r.count ? `${r.count}×` : ''}</span></div>` : ''}
              </button>`;
            }).join('')}</div>`;
      return wrapOvpCard({
        id: cardId, title: isIO ? 'Innenaufträge' : 'Kostenstellen',
        headerExtra: toggle, openTarget: 'cost_objects', editMode, isMobile, bodyHtml
      });
    }

    case 'cost-types': {
      const items = (cur?.byCategory || []).slice(0, limit);
      const totalExp = Math.max(1, safeNum(cur?.expense));
      const bodyHtml = !items.length
        ? '<p class="text-xs text-zinc-500 py-2">Keine Ausgaben im Zeitraum.</p>'
        : `<div class="space-y-1.5">${items.map(c => {
            const share = Math.max(0, safeNum(c.amount)) / totalExp;
            return `<div class="space-y-0.5">
              <div class="flex justify-between gap-2 text-[11px]">
                <span class="text-zinc-300 truncate">${esc(c.name)}</span>
                <span class="font-mono tabular-nums text-zinc-200 shrink-0">${esc(eur0(c.amount))} <span class="text-zinc-500">${esc(pct0(share))}</span></span>
              </div>
              <div class="ovp-bar-track"><div class="h-full bg-sky-400/85 rounded-full" style="width:${Math.min(100, Math.max(3, share * 100)).toFixed(1)}%"></div></div>
            </div>`;
          }).join('')}</div>`;
      return wrapOvpCard({ id: cardId, title: 'Kostenarten', badge: `${items.length}/${(cur?.byCategory || []).length}`, openTarget: 'more:cat', editMode, isMobile, bodyHtml });
    }

    case 'carbon-ledger': {
      const cSum = carbonSummary || { total: 0, count: 0, bySector: {} };
      const secRows = CO2_SECTORS
        .map(s => ({ ...s, kg: safeNum(cSum.bySector?.[s.id]) }))
        .filter(s => s.kg > 0.05)
        .sort((a, b) => b.kg - a.kg);
      const secTotal = secRows.reduce((acc, s) => acc + s.kg, 0) || 0;
      const r = 30, cx = 41, cy = 41, circ = 2 * Math.PI * r;
      let offset = 0;
      const arcs = secTotal > 0 ? secRows.map(s => {
        const len = (s.kg / secTotal) * circ;
        const svg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${s.color}" stroke-width="11" stroke-dasharray="${len.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"><title>${esc(s.label)}: ${esc(fmtCo2(s.kg))}</title></circle>`;
        offset += len;
        return svg;
      }).join('') : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(63,63,70,0.45)" stroke-width="11"/>`;
      const bodyHtml = !hasCarbon
        ? '<p class="text-xs text-zinc-500 py-2">CO₂e-Tabelle nicht verfügbar.</p>'
        : secTotal <= 0
          ? `<div class="flex items-center justify-between py-2 text-xs text-zinc-500"><span>Keine CO₂e-Buchungen in dieser Periode.</span></div>`
          : `<div class="flex items-center gap-3">
              <div class="ovp-donut-box relative">
                <svg viewBox="0 0 82 82" class="w-full h-full" aria-hidden="true">${arcs}</svg>
                <div class="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                  <span class="text-[11px] font-mono font-semibold text-zinc-100 leading-none">${esc(fmtCo2(cSum.total))}</span>
                  <span class="text-[9px] text-zinc-500 mt-0.5">CO₂e</span>
                </div>
              </div>
              <div class="flex-1 min-w-0 space-y-1">
                ${secRows.slice(0, isMobile ? 3 : 4).map(s => `<div class="flex items-center justify-between gap-1.5 text-[11px]">
                  <span class="flex items-center gap-1.5 min-w-0 text-zinc-300"><i class="w-2 h-2 rounded-full shrink-0" style="background-color:${s.color}"></i><span class="truncate">${esc(s.label)}</span></span>
                  <span class="font-mono tabular-nums text-zinc-200 shrink-0">${esc(fmtCo2(s.kg))}</span>
                </div>`).join('')}
              </div>
            </div>`;
      return wrapOvpCard({
        id: cardId, title: 'CO₂e-Fußabdruck', badge: cSum.count ? `${cSum.count} Eintr.` : (range?.label || ''),
        openTarget: 'tab:co2', editMode, isMobile, bodyHtml
      });
    }

    case 'top-merchants': {
      const items = (cur?.byMerchant || []).slice(0, limit);
      const maxM = Math.max(1, ...items.map(m => safeNum(m.amount)));
      const bodyHtml = !items.length
        ? '<p class="text-xs text-zinc-500 py-2">Keine Händlerbuchungen.</p>'
        : `<div class="space-y-1.5">${items.map(m => {
            const w = Math.min(100, Math.max(4, (safeNum(m.amount) / maxM) * 100));
            return `<div class="space-y-0.5">
              <div class="flex items-center justify-between gap-2 text-[11px]">
                <span class="text-zinc-300 truncate">${esc(m.name)} <span class="text-zinc-500">(${m.count}×)</span></span>
                <span class="font-mono tabular-nums text-zinc-200 shrink-0">${esc(eur0(m.amount))}</span>
              </div>
              <div class="ovp-bar-track"><div class="h-full bg-emerald-500/75 rounded-full" style="width:${w.toFixed(1)}%"></div></div>
            </div>`;
          }).join('')}</div>`;
      return wrapOvpCard({ id: cardId, title: 'Top-Händler', badge: `Top ${items.length}`, openTarget: 'more:merchants', editMode, isMobile, bodyHtml });
    }

    case 'income': {
      const items = (cur?.incomeByCategory || []).filter(c => !(hideSal && window.FinPrivacy?.isSalaryAccount(c.id, c.name))).slice(0, limit);
      const bodyHtml = !items.length
        ? '<p class="text-xs text-zinc-500 py-2">Keine sichtbaren Einnahmen.</p>'
        : `<div class="divide-y divide-zinc-800/50">${items.map(c => `<div class="flex items-center justify-between gap-2 py-1 text-[11px]">
            <span class="text-zinc-300 truncate"><span class="font-mono text-zinc-500 mr-1">${esc(c.id)}</span>${esc(c.name)}</span>
            <span class="font-mono tabular-nums text-emerald-400 shrink-0">${esc(eur0(c.amount))}</span>
          </div>`).join('')}</div>`;
      return wrapOvpCard({ id: cardId, title: 'Einnahmen (3xxx)', badge: esc(eur0(cur?.income)), openTarget: 'more:income', editMode, isMobile, bodyHtml });
    }

    case 'equipment-tco': {
      const rows = (hasEquipmentTco && Array.isArray(equipmentTco) ? equipmentTco : [])
        .slice().sort((a, b) => safeNum(b.total_tco) - safeNum(a.total_tco)).slice(0, limit);
      const bodyHtml = !rows.length
        ? '<p class="text-xs text-zinc-500 py-2">Keine Equipment-Daten erfasst.</p>'
        : `<div class="divide-y divide-zinc-800/50">${rows.map(r => `<div class="flex items-center justify-between gap-2 py-1 text-[11px]">
            <span class="text-zinc-300 truncate">${esc(r.name)}</span>
            <span class="font-mono tabular-nums text-sky-300 shrink-0">${esc(eur0(r.total_tco))}</span>
          </div>`).join('')}</div>`;
      return wrapOvpCard({ id: cardId, title: 'Equipment / TCO', badge: rows.length ? `${rows.length}` : '', openTarget: 'more:equipment', editMode, isMobile, bodyHtml });
    }

    case 'balances': {
      const accRows = [];
      for (const [id, v] of (bal ? bal.entries() : [])) {
        if (!LIQUID_ACCOUNT_IDS.has(String(id))) continue;
        const a = map?.get(String(id));
        accRows.push({ id: String(id), name: a?.name || String(id), amount: safeNum(v) });
      }
      accRows.sort((a, b) => a.id.localeCompare(b.id));
      const shown = accRows.slice(0, isMobile ? 4 : 6);
      const bodyHtml = !shown.length
        ? '<p class="text-xs text-zinc-500 py-2">Keine liquiden Salden.</p>'
        : `<div class="divide-y divide-zinc-800/50">${shown.map(a => `<div class="flex items-center justify-between gap-2 py-1 text-[11px]">
            <span class="text-zinc-300 truncate"><span class="font-mono text-zinc-500 mr-1">${esc(a.id)}</span>${esc(a.name)}</span>
            <span class="font-mono tabular-nums shrink-0 ${a.amount < 0 ? 'text-amber-400' : 'text-zinc-100'}">${esc(eur0(a.amount))}</span>
          </div>`).join('')}</div>`;
      return wrapOvpCard({ id: cardId, title: 'Kontostände', badge: `${shown.length}`, openTarget: 'more:accounts', editMode, isMobile, bodyHtml });
    }

    case 'actions-export': {
      const bodyHtml = `<div class="space-y-1.5" data-lp-stop>
        <button type="button" data-ovp-action="csv-matrix" class="w-full min-h-[34px] px-2.5 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 text-left flex items-center justify-between"><span>Monatsbericht CSV</span><span class="text-zinc-500">↓</span></button>
        <button type="button" data-ovp-action="csv-docs" class="w-full min-h-[34px] px-2.5 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 text-left flex items-center justify-between"><span>Belegliste CSV</span><span class="text-zinc-500">↓</span></button>
        <button type="button" data-ovp-action="reload" class="w-full min-h-[34px] px-2.5 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-300 text-left flex items-center justify-between"><span>Daten neu laden</span><span class="text-zinc-500">↻</span></button>
      </div>`;
      return wrapOvpCard({
        id: cardId, title: 'Export & Aktionen', badge: `${docsCount || 0} Bel.`,
        openTarget: 'more:export', editMode, isMobile, bodyHtml
      });
    }

    default:
      return '';
  }
}

/** Empty-State, falls der Nutzer alle Karten ausgeblendet hat. */
export function renderOvpEmptyState() {
  return `<div class="stash-card rounded-2xl p-8 text-center space-y-3 border border-dashed border-zinc-700">
    <div class="text-base font-medium text-zinc-200">Alle Karten sind ausgeblendet</div>
    <p class="text-xs text-zinc-400">Blende einzelne Karten wieder ein oder stelle das Standard-Layout für diese Ansicht wieder her.</p>
    <div class="flex flex-wrap justify-center gap-2">
      <button type="button" data-ovp-manage class="px-3.5 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-100">Karten verwalten</button>
      <button type="button" data-ovp-reset class="px-3.5 py-2 rounded-xl stash-brand-grad text-xs font-semibold">Standard wiederherstellen</button>
    </div>
  </div>`;
}

/** Pointer-basiertes Drag & Drop (Mouse & Touch) ohne externe Dependencies. */
export function bindOvpDragAndDrop(gridEl, { onReorder }) {
  if (!gridEl) return;
  let draggingId = null;
  let dropTargetEl = null;
  let dropAfter = false;

  const clearDropHighlight = () => {
    if (dropTargetEl) {
      dropTargetEl.classList.remove('ovp-drop-target');
      dropTargetEl = null;
    }
  };

  gridEl.querySelectorAll('[data-ovp-handle]').forEach(handle => {
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const cardEl = handle.closest('[data-ovp-card]');
      if (!cardEl) return;
      e.preventDefault();
      e.stopPropagation();

      draggingId = cardEl.dataset.ovpCard;
      cardEl.style.opacity = '0.45';
      cardEl.style.transform = 'scale(0.98)';
      try { handle.setPointerCapture(e.pointerId); } catch {}

      const onMove = ev => {
        if (!draggingId) return;
        const under = document.elementFromPoint(ev.clientX, ev.clientY);
        const target = under?.closest('[data-ovp-card]');
        clearDropHighlight();
        if (target && target !== cardEl && gridEl.contains(target)) {
          const rect = target.getBoundingClientRect();
          dropAfter = ev.clientY > rect.top + rect.height / 2;
          target.classList.add('ovp-drop-target');
          dropTargetEl = target;
        }
      };

      const onUp = () => {
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        handle.removeEventListener('pointercancel', onUp);
        cardEl.style.opacity = '';
        cardEl.style.transform = '';
        const targetId = dropTargetEl?.dataset?.ovpCard || null;
        const srcId = draggingId;
        const after = dropAfter;
        draggingId = null;
        clearDropHighlight();
        if (srcId && targetId && srcId !== targetId && typeof onReorder === 'function') {
          onReorder(srcId, targetId, after);
        }
      };

      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
      handle.addEventListener('pointercancel', onUp);
    });
  });
}

/** Modal / Bottom Sheet zum Ein-/Ausblenden & Zurücksetzen des aktuellen Viewport-Profils. */
export function openManageCardsModal({ profile, cards, config, onToggle, onReset }) {
  const overlay = document.createElement('div');
  overlay.className = 'fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Karten verwalten');
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });

  const hiddenSet = new Set(config?.hidden || []);
  const cardMap = new Map((cards || []).map(c => [c.id, c]));
  const ordered = (config?.order || []).map(id => cardMap.get(id)).filter(Boolean);

  overlay.innerHTML = `<div class="bg-zinc-900 border border-zinc-800 rounded-t-2xl sm:rounded-2xl w-full sm:max-w-md shadow-2xl max-h-[85vh] flex flex-col text-zinc-100">
    <div class="flex items-center justify-between gap-2 px-4 py-3 border-b border-zinc-800">
      <div>
        <h3 class="text-sm font-semibold">Karten verwalten</h3>
        <p class="text-[11px] text-zinc-400">Profil: ${profile === 'mobile' ? 'Mobile (1-spaltig)' : 'Desktop (4–5 Spalten Masonry)'}</p>
      </div>
      <button type="button" data-ovp-m-close class="w-8 h-8 rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-white text-lg leading-none" aria-label="Schließen">×</button>
    </div>
    <div class="p-3 overflow-y-auto divide-y divide-zinc-800/70">
      ${ordered.map(c => {
        const checked = !hiddenSet.has(c.id);
        return `<label class="flex items-center justify-between gap-3 py-2.5 px-1.5 cursor-pointer hover:bg-zinc-800/40 rounded-lg min-h-[44px]">
          <div class="min-w-0">
            <div class="text-sm font-medium text-zinc-100 truncate">${esc(c.title)}</div>
            <div class="text-[11px] text-zinc-500 truncate">${esc(c.desc)}</div>
          </div>
          <input type="checkbox" data-ovp-m-toggle="${esc(c.id)}" ${checked ? 'checked' : ''} class="w-4 h-4 accent-emerald-500 shrink-0"/>
        </label>`;
      }).join('')}
    </div>
    <div class="flex items-center justify-between gap-2 px-4 py-3 border-t border-zinc-800 bg-zinc-950/60">
      <button type="button" data-ovp-m-reset class="text-xs text-amber-300 hover:text-amber-200 underline">Standard wiederherstellen</button>
      <button type="button" data-ovp-m-close class="px-3.5 py-1.5 rounded-xl stash-brand-grad text-xs font-semibold">Fertig</button>
    </div>
  </div>`;

  overlay.querySelectorAll('[data-ovp-m-close]').forEach(b => b.addEventListener('click', close));
  overlay.querySelectorAll('[data-ovp-m-toggle]').forEach(inp => inp.addEventListener('change', () => {
    const id = inp.dataset.ovpMToggle;
    if (typeof onToggle === 'function') onToggle(id, inp.checked);
  }));
  overlay.querySelector('[data-ovp-m-reset]')?.addEventListener('click', () => {
    if (typeof onReset === 'function') onReset();
    close();
  });

  document.body.appendChild(overlay);
}
