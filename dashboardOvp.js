// dashboardOvp.js – Dichte, anpassbare SAP Fiori Overview Page (OVP) für Desktop (5-Spalten-Grid) & Mobile (1 Spalte).
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const eur0 = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const pct0 = n => (Number.isFinite(n) ? (n * 100).toLocaleString('de-DE', { maximumFractionDigits: 0 }) + '%' : '–');
const safeNum = n => (Number.isFinite(Number(n)) ? Number(n) : 0);

const LIQUID_ACCOUNT_IDS = new Set(['1010', '1020', '1110', '1120', '1200', '2110']);
const CAT_COLORS = ['#2DD4BF', '#38BDF8', '#818CF8', '#A78BFA'];
const CO2_SECTORS = [
  { id: 'mobility',    label: 'Mobilität',        color: '#38BDF8', colorEnd: '#0284C7' },
  { id: 'nutrition',   label: 'Ernährung',        color: '#2DD4BF', colorEnd: '#0D9488' },
  { id: 'housing',     label: 'Wohnen & Energie', color: '#818CF8', colorEnd: '#4F46E5' },
  { id: 'consumption', label: 'Konsum',           color: '#A78BFA', colorEnd: '#7C3AED' }
];
const fmtCo2 = kg => Math.abs(Number(kg || 0)) >= 1000
  ? `${(Number(kg) / 1000).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} t`
  : `${Number(kg || 0).toLocaleString('de-DE', { maximumFractionDigits: 0 })} kg`;

function wrapOvpCard({ id, title, badge = '', badgeHtml = '', headerExtra = '', bodyHtml, footerHtml = '', openTarget = '', editMode = false, isMobile = false, alertStyle = false, heroStyle = false, extraCls = '' }) {
  const surfaceCls = editMode
    ? 'ovp-surface-edit'
    : alertStyle
      ? 'ovp-surface-alert'
      : heroStyle
        ? 'ovp-surface-hero'
        : 'ovp-surface';

  const handleVisibleCls = editMode
    ? 'opacity-100 text-[#2DD4BF] hover:text-teal-200'
    : (isMobile ? 'hidden' : 'opacity-0 group-hover/ovp:opacity-100 text-[var(--text-dim)] hover:text-[var(--text)]');

  const hideBtn = editMode
    ? `<button type="button" data-ovp-hide="${esc(id)}" data-lp-stop title="Karte ausblenden" aria-label="Karte ausblenden" class="w-5 h-5 inline-flex items-center justify-center rounded bg-[var(--surface-subtle)] hover:bg-[var(--card-hover)] border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] text-xs shrink-0">×</button>`
    : '';

  const dragHandle = `<button type="button" data-ovp-handle="${esc(id)}" data-lp-stop title="Zum Umsortieren ziehen" aria-label="Zum Umsortieren ziehen" style="touch-action:none" class="${handleVisibleCls} w-4 h-5 inline-flex items-center justify-center rounded hover:bg-[var(--card-hover)] cursor-grab active:cursor-grabbing text-[11px] leading-none transition-opacity shrink-0">⋮⋮</button>`;

  const navAttr = (!editMode && openTarget) ? `role="button" tabindex="0" data-ovp-open="${esc(openTarget)}"` : '';
  const cursorCls = (!editMode && openTarget) ? 'cursor-pointer' : '';
  const renderedBadge = badgeHtml || (badge ? `<span class="text-[10px] font-mono text-[var(--text-muted)] bg-[var(--surface-subtle)] border border-[var(--border)] rounded-md px-1.5 py-0.5 whitespace-nowrap">${esc(badge)}</span>` : '');

  return `<article data-ovp-card="${esc(id)}" ${navAttr} class="ovp-card ${surfaceCls} ${extraCls} group/ovp rounded-[14px] transition-colors select-none ${cursorCls} focus:outline-none focus:ring-2 focus:ring-teal-400/40">
    <div class="flex items-center justify-between gap-1.5 mb-2.5 min-h-[22px]">
      <div class="flex items-center gap-1 min-w-0">
        ${dragHandle}
        <h3 class="text-[11px] uppercase tracking-[0.06em] font-semibold ${alertStyle ? 'text-[#F59E0B]' : 'text-[var(--text-muted)]'} truncate">${esc(title)}</h3>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        ${headerExtra}
        ${renderedBadge}
        ${hideBtn}
      </div>
    </div>
    <div class="min-w-0 flex-1 flex flex-col">${bodyHtml}</div>
    ${footerHtml ? `<div class="pt-2.5 mt-3 border-t border-[var(--border)]">${footerHtml}</div>` : ''}
  </article>`;
}

/** Erzeugt ein kompaktes Karten-HTML für die gegebene cardId. */
export function renderOvpCard(cardId, ctx) {
  const { isMobile, editMode, range, cur, avg6, nwLabel, nwDisplay, nwPrev, nwBuckets, hasRealAssets, showTotalNw, series, monthShort, clearing, emberClearing, topClearingItems, coRep, lpCoMode, hasCo, buildClusters, carbonSummary, hasCarbon, bal, map, equipmentTco, hasEquipmentTco, hideSal, docsCount, extraCls = '' } = ctx;
  const limit = isMobile ? 3 : 5;

  switch (cardId) {
    case 'net-worth': {
      const val = safeNum(nwDisplay);
      const delta = nwPrev != null && Number.isFinite(nwPrev) ? val - nwPrev : null;
      const pctDelta = nwPrev != null && Number.isFinite(nwPrev) && Math.abs(nwPrev) >= 1
        ? ((delta / Math.abs(nwPrev)) * 100)
        : null;
      const deltaHtml = delta == null
        ? '<span class="text-[11px] text-[var(--text-dim)]">kein Vormonat</span>'
        : Math.abs(delta) < 0.005
          ? '<span class="text-[11px] text-[var(--text-muted)]">± 0 €</span>'
          : `<span class="inline-flex items-center gap-1 text-[11px] font-medium font-mono tabular-nums ${delta > 0 ? 'text-[#2DD4BF]' : 'text-[#F87171]'}">${delta > 0 ? '↗ +' : '↘ −'}${esc(eur0(Math.abs(delta)))}</span> <span class="text-[11px] text-[var(--text-muted)]">vs. VM${pctDelta != null ? ` (${pctDelta >= 0 ? '+' : ''}${pctDelta.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%)` : ''}</span>`;
      const inc = safeNum(cur?.income), exp = safeNum(cur?.expense), net = safeNum(cur?.net);
      const netSign = net > 0 ? '+' : (net < 0 ? '−' : '');
      const savingsRate = inc > 0 ? net / inc : null;
      const toggle = hasRealAssets ? `<div class="inline-flex bg-[var(--surface-subtle)] p-0.5 rounded-md border border-[var(--border)] text-[10px]" data-lp-stop>
        <button type="button" data-nw-mode="liquid" class="px-1.5 py-0.5 rounded ${!showTotalNw ? 'bg-[#2DD4BF] text-[#0B0F14] font-semibold' : 'text-[var(--text-muted)] hover:text-[var(--text)]'}">Liq.</button>
        <button type="button" data-nw-mode="total" class="px-1.5 py-0.5 rounded ${showTotalNw ? 'bg-[#2DD4BF] text-[#0B0F14] font-semibold' : 'text-[var(--text-muted)] hover:text-[var(--text)]'}">Ges.</button>
      </div>` : '';
      const b = nwBuckets || { liquid1000: 0, depot1100: 0, assets1500: 0, debt2100: 0 };
      const structItems = [
        { label: 'Liq.', val: b.liquid1000, color: '#2DD4BF' },
        { label: 'Dep.', val: b.depot1100,  color: '#38BDF8' },
        ...(b.assets1500 > 0 ? [{ label: 'Sach.', val: b.assets1500, color: '#A78BFA' }] : []),
        ...(b.debt2100 > 0 ? [{ label: 'Sch.', val: b.debt2100, color: '#818CF8' }] : [])
      ].filter(x => x.val > 0.005);
      const structSum = structItems.reduce((s, x) => s + x.val, 0) || 1;
      const structBarHtml = structItems.length ? `<div class="mt-4">
        <div class="ovp-bar-track-lg flex gap-0.5">${structItems.map(x => `<div style="width:${((x.val / structSum) * 100).toFixed(1)}%;background-color:${x.color}" title="${esc(x.label)}: ${esc(eur0(x.val))}" class="h-full first:rounded-l-full last:rounded-r-full"></div>`).join('')}</div>
        <div class="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[var(--text-muted)] font-mono tabular-nums">
          ${structItems.map(x => `<span class="inline-flex items-center gap-1.5"><i class="w-1.5 h-1.5 rounded-full inline-block shrink-0" style="background-color:${x.color}"></i>${esc(x.label)}</span>`).join('')}
        </div>
      </div>` : '';
      return wrapOvpCard({
        id: cardId, title: nwLabel, headerExtra: toggle, openTarget: 'wealth', editMode, isMobile, heroStyle: true, extraCls,
        bodyHtml: `<div class="flex flex-col justify-between flex-1">
          <div>
            <div class="text-[28px] leading-tight font-semibold tracking-tight font-mono tabular-nums ${val >= 0 ? 'text-[var(--text)]' : 'text-[#F87171]'}">${esc(eur(val))}</div>
            <div class="mt-1.5 flex flex-wrap items-center gap-1.5">${deltaHtml}</div>
          </div>
          ${structBarHtml}
        </div>`,
        footerHtml: `<div class="space-y-1.5 text-[11px]">
          <div class="flex justify-between gap-2"><span class="text-[var(--text-muted)]">Einnahmen</span><span class="font-mono tabular-nums text-[var(--text)]">${esc(eur0(inc))}</span></div>
          <div class="flex justify-between gap-2"><span class="text-[var(--text-muted)]">Ausgaben</span><span class="font-mono tabular-nums text-[var(--text)]">${esc(eur0(exp))}</span></div>
          <div class="pt-1.5 mt-1 border-t border-[var(--border)] flex justify-between gap-2 font-semibold"><span class="text-[var(--text-muted)]">Netto-Saldo${savingsRate != null ? ` <span class="font-normal">(${esc(pct0(savingsRate))})</span>` : ''}</span><span class="font-mono tabular-nums ${net >= 0 ? 'text-[#2DD4BF]' : 'text-[#F87171]'}">${netSign}${esc(eur0(Math.abs(net)))}</span></div>
        </div>`
      });
    }

    case 'contribution-margin': {
      const inc = safeNum(cur?.income), db1 = safeNum(cur?.cascade?.db1), db2 = safeNum(cur?.cascade?.db2), rest = safeNum(cur?.cascade?.rest);
      const hasAvg = avg6 && avg6.monthsUsed > 0;
      const rows = [
        { label: 'Einnahmen', val: inc, avg: hasAvg ? safeNum(avg6.income) : null, base: true, color: '#2DD4BF' },
        { label: 'DB I (Fix)', val: db1, avg: hasAvg ? safeNum(avg6.cascade?.db1) : null, color: db1 >= 0 ? '#38BDF8' : '#F87171' },
        { label: 'DB II (Var.)', val: db2, avg: hasAvg ? safeNum(avg6.cascade?.db2) : null, color: db2 >= 0 ? '#818CF8' : '#F87171' },
        { label: 'Rest / DB III', val: rest, avg: hasAvg ? safeNum(avg6.cascade?.rest) : null, color: rest >= 0 ? '#2DD4BF' : '#F87171' }
      ];
      const maxAbs = Math.max(1, ...rows.map(r => Math.max(Math.abs(r.val), r.avg != null ? Math.abs(r.avg) : 0)));
      const bodyHtml = `<div class="space-y-2.5">${rows.map(r => {
        const share = inc > 0 ? r.val / inc : null;
        const w = Math.abs(r.val) < 0.005 ? 0 : Math.min(100, Math.max(3, (Math.abs(r.val) / maxAbs) * 100));
        const markerLeft = r.avg != null && Math.abs(r.avg) >= 0.005 ? Math.min(98, Math.max(2, (Math.abs(r.avg) / maxAbs) * 100)) : null;
        const avgDiff = r.avg != null ? r.val - r.avg : null;
        const avgTip = r.avg != null ? `6M-Ø: ${eur0(r.avg)}` : '';
        return `<div class="space-y-1" title="${esc(avgTip)}">
          <div class="ovp-db-grid">
            <span class="text-[var(--text)] truncate">${esc(r.label)}</span>
            <span class="font-mono tabular-nums text-right ${r.val < -0.005 ? 'text-[#F87171]' : 'text-[var(--text)]'}">${esc(eur0(r.val))}</span>
            <span class="font-mono tabular-nums text-right text-[var(--text-muted)] w-9">${r.base ? (inc > 0 ? '100%' : '–') : pct0(share)}</span>
          </div>
          <div class="ovp-bar-track">
            <div class="h-full rounded-full" style="width:${w.toFixed(1)}%;background-color:${r.color}"></div>
            ${markerLeft != null ? `<span class="ovp-bar-marker" style="left:${markerLeft.toFixed(1)}%" title="${esc(avgTip)}"></span>` : ''}
          </div>
          ${avgDiff != null ? `<div class="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums leading-tight">
            <span class="text-[#94A3B8]">Ø6M: ${esc(eur0(r.avg))}</span>
            <span class="${avgDiff >= 0 ? 'text-[#2DD4BF]' : 'text-[#F87171]'}">${avgDiff >= 0 ? '+' : '−'}${esc(eur0(Math.abs(avgDiff)))}</span>
          </div>` : ''}
        </div>`;
      }).join('')}</div>`;
      return wrapOvpCard({ id: cardId, title: 'Deckungsbeitrag', badge: hasAvg ? `Ø ${avg6.monthsUsed}M` : (range?.label || ''), openTarget: 'db', editMode, isMobile, extraCls, bodyHtml });
    }

    case 'monthly-flow': {
      const recent = (series || []).slice(isMobile ? -4 : -6);
      const current = recent.length ? recent[recent.length - 1] : null;
      const maxVal = Math.max(1, ...recent.map(s => Math.max(safeNum(s.income), safeNum(s.expense))));
      const activeExp = recent.filter(s => safeNum(s.expense) > 0);
      const avgExp = activeExp.length ? activeExp.reduce((s, r) => s + safeNum(r.expense), 0) / activeExp.length : 0;
      const hasData = recent.some(s => Math.abs(safeNum(s.income)) >= 0.005 || Math.abs(safeNum(s.expense)) >= 0.005);

      let chartHtml = '<div class="ovp-hero-chart-box items-center justify-center text-xs text-[var(--text-dim)]">Keine Monatsdaten</div>';
      if (hasData && current) {
        const W = 280, H = 152, pt = 14, pb = 22;
        const slotW = W / recent.length;
        const y = v => pt + (H - pt - pb) * (1 - Math.max(0, v) / maxVal);
        const minNet = Math.min(0, ...recent.map(s => safeNum(s.net)));
        const maxNet = Math.max(maxVal * 0.45, ...recent.map(s => safeNum(s.net)));
        const netSpan = Math.max(1, maxNet - minNet);
        const yNet = v => pt + (H - pt - pb) * (1 - (v - minNet) / netSpan);
        const avgY = y(avgExp);
        const netPts = recent.map((s, idx) => `${(idx * slotW + slotW / 2).toFixed(1)},${yNet(safeNum(s.net)).toFixed(1)}`).join(' ');
        const uid = `mf-${isMobile ? 'm' : 'd'}`;
        chartHtml = `<div class="ovp-hero-chart-box"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMax meet" aria-hidden="true">
          <defs>
            <linearGradient id="${uid}-inc" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#2DD4BF" stop-opacity="0.98"/>
              <stop offset="100%" stop-color="#0D9488" stop-opacity="0.52"/>
            </linearGradient>
            <linearGradient id="${uid}-exp" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#64748B" stop-opacity="0.88"/>
              <stop offset="100%" stop-color="#1E2633" stop-opacity="0.65"/>
            </linearGradient>
            <filter id="${uid}-glow" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="2.4" result="blur"/>
              <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
            </filter>
          </defs>
          <line x1="0" y1="${H - pb}" x2="${W}" y2="${H - pb}" stroke="#1E2633" stroke-width="1"/>
          ${avgExp > 0 ? `<line x1="0" y1="${avgY.toFixed(1)}" x2="${W}" y2="${avgY.toFixed(1)}" stroke="#64748B" stroke-width="1" stroke-dasharray="3 3" opacity="0.45"/>` : ''}
          ${recent.map((s, idx) => {
            const isCur = idx === recent.length - 1;
            const cx = idx * slotW + slotW / 2;
            const bw = recent.length <= 4 ? (isCur ? 16 : 12) : (isCur ? 12 : 9);
            const incH = Math.max(s.income > 0 ? 3 : 0, H - pb - y(s.income));
            const expH = Math.max(s.expense > 0 ? 3 : 0, H - pb - y(s.expense));
            return `<g opacity="${isCur ? 1 : 0.72}">
              <rect x="${(cx - bw - 1.5).toFixed(1)}" y="${(H - pb - incH).toFixed(1)}" width="${bw}" height="${incH.toFixed(1)}" rx="3" fill="url(#${uid}-inc)"/>
              <rect x="${(cx + 1.5).toFixed(1)}" y="${(H - pb - expH).toFixed(1)}" width="${bw}" height="${expH.toFixed(1)}" rx="3" fill="url(#${uid}-exp)"/>
              <text x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle" font-size="10" font-weight="${isCur ? '600' : '400'}" fill="${isCur ? '#F1F5F9' : '#94A3B8'}">${esc(monthShort(s.month))}</text>
            </g>`;
          }).join('')}
          <polyline fill="none" stroke="#38BDF8" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${netPts}" filter="url(#${uid}-glow)"/>
          ${recent.map((s, idx) => {
            const cx = idx * slotW + slotW / 2;
            const ny = yNet(safeNum(s.net));
            const isCur = idx === recent.length - 1;
            return `<circle cx="${cx.toFixed(1)}" cy="${ny.toFixed(1)}" r="${isCur ? '3.5' : '2.25'}" fill="${safeNum(s.net) >= 0 ? '#38BDF8' : '#F87171'}" stroke="#0B0F14" stroke-width="1.2"/>`;
          }).join('')}
        </svg></div>`;
      }
      const net = safeNum(current?.net);
      return wrapOvpCard({
        id: cardId, title: 'Einnahmen & Ausgaben', badge: isMobile ? '4M' : '6M · Ø', openTarget: 'monthly', editMode, isMobile, extraCls,
        bodyHtml: `<div class="flex-1 flex items-center">${chartHtml}</div>`,
        footerHtml: `<div class="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums whitespace-nowrap overflow-hidden">
          <span class="flex flex-col min-w-0">
            <span class="inline-flex items-center gap-1 text-[10px] font-sans text-[var(--text-muted)]"><i class="w-2 h-2 rounded-sm bg-[#2DD4BF] inline-block shrink-0"></i>Einnahmen</span>
            <span class="text-[var(--text)] font-semibold">${esc(eur0(current?.income))}</span>
          </span>
          <span class="flex flex-col min-w-0">
            <span class="inline-flex items-center gap-1 text-[10px] font-sans text-[var(--text-muted)]"><i class="w-2 h-2 rounded-sm bg-[#475569] inline-block shrink-0"></i>Ausgaben</span>
            <span class="text-[var(--text)] font-semibold">${esc(eur0(current?.expense))}</span>
          </span>
          <span class="flex flex-col items-end min-w-0">
            <span class="inline-flex items-center gap-1 text-[10px] font-sans text-[var(--text-muted)]"><i class="w-2 h-0.5 rounded bg-[#38BDF8] inline-block shrink-0"></i>Saldo</span>
            <span class="font-semibold ${net >= 0 ? 'text-[#2DD4BF]' : 'text-[#F87171]'}">${net > 0 ? '+' : ''}${esc(eur0(net))}</span>
          </span>
        </div>`
      });
    }

    case 'clearing': {
      const c4990 = safeNum(clearing?.count), s4990 = safeNum(clearing?.sum);
      const c1900 = safeNum(emberClearing?.count), s1900 = safeNum(emberClearing?.sum);
      const totalOpen = c4990 + c1900;
      const isAlert = totalOpen > 0;
      const topList = (topClearingItems || []).slice(0, isMobile ? 2 : 3);
      const topHtml = topList.length ? `<div class="mt-3 space-y-1.5" data-lp-stop>
        ${topList.map(it => `<button type="button" ${it.docId ? `data-dd-open-doc="${esc(it.docId)}"` : 'data-lp-clearing'} class="ovp-clearing-item">
          <span class="truncate min-w-0 flex items-center gap-1.5">${it.date ? `<span class="font-mono text-[#94A3B8] shrink-0">${esc(it.date)}</span>` : ''}<span class="truncate">${esc(it.label)}</span></span>
          <span class="font-mono font-semibold tabular-nums shrink-0 text-[#F87171]">${esc(eur0(-Math.abs(it.amount)))}</span>
        </button>`).join('')}
      </div>` : '';

      return wrapOvpCard({
        id: cardId, title: 'Klärungsposten',
        badgeHtml: isAlert ? `<span class="ovp-badge-open">${totalOpen} offen</span>` : '<span class="text-[10px] font-mono text-[#2DD4BF] bg-[#2DD4BF]/10 border border-[#2DD4BF]/30 rounded-full px-2 py-0.5">OK</span>',
        openTarget: 'clearing', editMode, isMobile, alertStyle: isAlert, extraCls,
        bodyHtml: isAlert
          ? `<div class="flex items-baseline justify-between gap-2">
               <div class="text-2xl font-mono font-semibold text-[#F59E0B] tabular-nums leading-none">${totalOpen}</div>
               <div class="text-[11px] text-[#94A3B8] text-right font-mono tabular-nums leading-snug">
                 ${c4990 ? `<div>4990: ${c4990}× (${esc(eur0(s4990))})</div>` : ''}
                 ${c1900 ? `<div>1900: ${c1900}× (${esc(eur0(s1900))})</div>` : ''}
               </div>
             </div>
             ${topHtml}`
          : `<div class="flex items-center gap-2 py-2 text-xs text-[var(--text-muted)]"><span class="w-2 h-2 rounded-full bg-[#2DD4BF]"></span>Alles geklärt (4990 &amp; 1900 = 0)</div>`,
        footerHtml: `<span class="inline-flex items-center gap-1 text-[11px] font-medium ${isAlert ? 'text-[#F59E0B]' : 'text-[var(--text-muted)]'}">${isAlert ? 'Jetzt klären →' : 'Zum Journal →'}</span>`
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
      const toggle = `<div class="inline-flex bg-[var(--surface-subtle)] p-0.5 rounded-md border border-[var(--border)] text-[10px]" data-lp-stop>
        <button type="button" data-lp-co-mode="io" class="px-1.5 py-0.5 rounded ${isIO ? 'bg-[#2DD4BF] text-[#0B0F14] font-semibold' : 'text-[var(--text-muted)] hover:text-[var(--text)]'}">IA</button>
        <button type="button" data-lp-co-mode="cc" class="px-1.5 py-0.5 rounded ${!isIO ? 'bg-[#2DD4BF] text-[#0B0F14] font-semibold' : 'text-[var(--text-muted)] hover:text-[var(--text)]'}">KSt</button>
      </div>`;
      const bodyHtml = !hasCo
        ? '<p class="text-xs text-[var(--text-dim)] py-2">CO-Modul nicht aktiv.</p>'
        : !filtered.length
          ? `<p class="text-xs text-[var(--text-dim)] py-2">Keine bebuchten ${isIO ? 'Aufträge' : 'Kostenstellen'}.</p>`
          : `<div class="space-y-3">${filtered.map((r, idx) => {
              const segSum = r.segs.reduce((s, x) => s + x.amount, 0) || r.displayVal || 1;
              const barW = Math.min(100, Math.max(4, (r.displayVal / maxVal) * 100));
              const fallbackColor = CAT_COLORS[idx % CAT_COLORS.length];
              const segs = r.segs.length
                ? r.segs.map((s, si) => `<div style="width:${((s.amount / segSum) * 100).toFixed(1)}%;background-color:${CAT_COLORS[si % CAT_COLORS.length]}" title="${esc(s.label)}: ${esc(eur(s.amount))}" class="h-full first:rounded-l-full last:rounded-r-full"></div>`).join('')
                : `<div style="width:100%;background-color:${fallbackColor}" class="h-full rounded-full"></div>`;
              const topSeg = r.segs[0];
              const hasBudget = r.budget != null && safeNum(r.budget) > 0;
              const budRatio = hasBudget ? safeNum(r.ist) / safeNum(r.budget) : null;
              const budBadge = hasBudget
                ? `<span class="text-[10px] font-mono px-1.5 py-0.5 rounded-full ${budRatio > 1 ? 'bg-[#F87171]/15 text-[#F87171] border border-[#F87171]/30' : budRatio > 0.8 ? 'bg-[#F59E0B]/15 text-[#F59E0B] border border-[#F59E0B]/30' : 'bg-[#38BDF8]/15 text-[#38BDF8] border border-[#38BDF8]/30'}" title="Budget: ${esc(eur0(r.budget))}">${esc(pct0(budRatio))} B</span>`
                : '';
              return `<button type="button" data-lp-co-id="${esc(r.id)}" data-lp-stop class="w-full text-left hover:bg-[var(--card-hover)]/60 rounded-lg px-1.5 -mx-1.5 py-1 transition-colors">
                <div class="flex justify-between items-center gap-2 text-[12px] mb-1">
                  <span class="text-[var(--text)] truncate flex items-center gap-1.5 min-w-0"><span class="truncate">${esc(r.name)}</span>${budBadge}</span>
                  <span class="font-mono text-[var(--text)] tabular-nums shrink-0">${esc(eur0(r.displayVal))}</span>
                </div>
                <div class="ovp-bar-track-lg"><div class="h-full flex" style="width:${barW.toFixed(1)}%">${segs}</div></div>
                ${(topSeg || r.count) ? `<div class="flex items-center justify-between text-[11px] text-[#94A3B8] mt-1"><span class="truncate">${esc(topSeg?.label || '')}${topSeg ? ` ${esc(pct0(topSeg.amount / segSum))}` : ''}</span><span class="font-mono shrink-0">${r.count ? `${r.count}×` : ''}</span></div>` : ''}
              </button>`;
            }).join('')}</div>`;
      return wrapOvpCard({
        id: cardId, title: isIO ? 'Innenaufträge' : 'Kostenstellen',
        headerExtra: toggle, openTarget: 'cost_objects', editMode, isMobile, extraCls, bodyHtml
      });
    }

    case 'cost-types': {
      const items = (cur?.byCategory || []).slice(0, limit);
      const totalExp = Math.max(1, safeNum(cur?.expense));
      const catPalette = ['#38BDF8', '#818CF8', '#A78BFA', '#2DD4BF', '#475569'];
      const bodyHtml = !items.length
        ? '<p class="text-xs text-[var(--text-dim)] py-2">Keine Ausgaben im Zeitraum.</p>'
        : `<div class="space-y-2.5">${items.map((c, idx) => {
            const share = Math.max(0, safeNum(c.amount)) / totalExp;
            return `<div class="space-y-1">
              <div class="flex justify-between gap-2 text-[11px]">
                <span class="text-[var(--text)] truncate">${esc(c.name)}</span>
                <span class="font-mono tabular-nums text-[var(--text)] shrink-0">${esc(eur0(c.amount))} <span class="text-[#94A3B8] ml-1">${esc(pct0(share))}</span></span>
              </div>
              <div class="ovp-bar-track"><div class="h-full rounded-full" style="width:${Math.min(100, Math.max(3, share * 100)).toFixed(1)}%;background-color:${catPalette[idx % catPalette.length]}"></div></div>
            </div>`;
          }).join('')}</div>`;
      return wrapOvpCard({ id: cardId, title: 'Kostenarten', badge: `${items.length}/${(cur?.byCategory || []).length}`, openTarget: 'more:cat', editMode, isMobile, extraCls, bodyHtml });
    }

    case 'carbon-ledger': {
      const cSum = carbonSummary || { total: 0, count: 0, bySector: {} };
      const secRows = CO2_SECTORS
        .map(s => ({ ...s, kg: safeNum(cSum.bySector?.[s.id]) }))
        .filter(s => s.kg > 0.05)
        .sort((a, b) => b.kg - a.kg);
      const secTotal = secRows.reduce((acc, s) => acc + s.kg, 0) || 0;
      const r = 38, cx = 50, cy = 50, circ = 2 * Math.PI * r;
      const uid = `co2-${isMobile ? 'm' : 'd'}`;
      let offset = 0;
      const gapLen = secRows.length > 1 ? 6 : 0;
      const defs = secRows.map(s => `<linearGradient id="${uid}-${s.id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${s.color}"/><stop offset="100%" stop-color="${s.colorEnd || s.color}"/></linearGradient>`).join('');
      const arcs = secTotal > 0 ? secRows.map(s => {
        const rawLen = (s.kg / secTotal) * circ;
        const len = Math.max(rawLen > 2 ? 2 : 0, rawLen - gapLen);
        const svg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="url(#${uid}-${s.id})" stroke-width="10" stroke-linecap="round" stroke-dasharray="${len.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"><title>${esc(s.label)}: ${esc(fmtCo2(s.kg))}</title></circle>`;
        offset += rawLen;
        return svg;
      }).join('') : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#1E2633" stroke-width="10"/>`;
      const bodyHtml = !hasCarbon
        ? '<p class="text-xs text-[var(--text-dim)] py-2">CO₂e-Tabelle nicht verfügbar.</p>'
        : secTotal <= 0
          ? `<div class="flex items-center justify-between py-2 text-xs text-[var(--text-dim)]"><span>Keine CO₂e-Buchungen in dieser Periode.</span></div>`
          : `<div class="flex items-center gap-3.5">
              <div class="ovp-hero-donut-box relative">
                <svg viewBox="0 0 100 100" class="w-full h-full" aria-hidden="true">
                  <defs>${defs}
                    <filter id="${uid}-glow" x="-15%" y="-15%" width="130%" height="130%">
                      <feGaussianBlur stdDeviation="2" result="b"/>
                      <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
                    </filter>
                  </defs>
                  <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#1A222E" stroke-width="10"/>
                  <g filter="url(#${uid}-glow)">${arcs}</g>
                </svg>
                <div class="absolute inset-0 flex flex-col items-center justify-center pointer-events-none px-2 text-center">
                  <span class="text-[13px] font-mono font-semibold text-[var(--text)] leading-tight whitespace-nowrap">${esc(fmtCo2(cSum.total))}</span>
                  <span class="text-[10px] text-[#94A3B8] mt-0.5 leading-none">CO₂e</span>
                </div>
              </div>
              <div class="flex-1 min-w-0 space-y-2">
                ${secRows.slice(0, isMobile ? 3 : 4).map(s => `<div class="space-y-0.5">
                  <div class="flex items-center justify-between gap-1.5 text-[11px]">
                    <span class="flex items-center gap-1.5 min-w-0 text-[var(--text)]"><i class="w-2 h-2 rounded-full shrink-0" style="background-color:${s.color}"></i><span class="truncate">${esc(s.label)}</span></span>
                    <span class="font-mono tabular-nums text-[var(--text)] shrink-0">${esc(fmtCo2(s.kg))}</span>
                  </div>
                  <div class="ovp-bar-track"><div class="h-full rounded-full" style="width:${Math.min(100, Math.max(4, (s.kg / secTotal) * 100)).toFixed(1)}%;background-color:${s.color}"></div></div>
                </div>`).join('')}
              </div>
            </div>`;
      return wrapOvpCard({
        id: cardId, title: 'CO₂e-Fußabdruck', badge: cSum.count ? `${cSum.count} Eintr.` : (range?.label || ''),
        openTarget: 'tab:co2', editMode, isMobile, extraCls, bodyHtml
      });
    }

    case 'top-merchants': {
      const items = (cur?.byMerchant || []).slice(0, limit);
      const maxM = Math.max(1, ...items.map(m => safeNum(m.amount)));
      const bodyHtml = !items.length
        ? '<p class="text-xs text-[var(--text-dim)] py-2">Keine Händlerbuchungen.</p>'
        : `<div class="space-y-2">${items.map(m => {
            const w = Math.min(100, Math.max(4, (safeNum(m.amount) / maxM) * 100));
            return `<div class="space-y-1">
              <div class="flex items-center justify-between gap-2 text-[11px]">
                <span class="text-[var(--text)] truncate">${esc(m.name)} <span class="text-[#94A3B8]">(${m.count}×)</span></span>
                <span class="font-mono tabular-nums text-[var(--text)] shrink-0">${esc(eur0(m.amount))}</span>
              </div>
              <div class="ovp-bar-track"><div class="h-full rounded-full" style="width:${w.toFixed(1)}%;background-color:#2DD4BF;opacity:0.8"></div></div>
            </div>`;
          }).join('')}</div>`;
      return wrapOvpCard({ id: cardId, title: 'Top-Händler', badge: `Top ${items.length}`, openTarget: 'more:merchants', editMode, isMobile, extraCls, bodyHtml });
    }

    case 'income': {
      const items = (cur?.incomeByCategory || []).filter(c => !(hideSal && window.FinPrivacy?.isSalaryAccount(c.id, c.name))).slice(0, limit);
      const bodyHtml = !items.length
        ? '<p class="text-xs text-[var(--text-dim)] py-2">Keine sichtbaren Einnahmen.</p>'
        : `<div class="divide-y divide-[var(--border)]">${items.map(c => `<div class="flex items-center justify-between gap-2 py-1.5 text-[11px]">
            <span class="text-[var(--text)] truncate"><span class="font-mono text-[#94A3B8] mr-1">${esc(c.id)}</span>${esc(c.name)}</span>
            <span class="font-mono tabular-nums text-[#2DD4BF] shrink-0">${esc(eur0(c.amount))}</span>
          </div>`).join('')}</div>`;
      return wrapOvpCard({
        id: cardId, title: 'Einnahmen (3xxx)', badge: esc(eur0(cur?.income)), openTarget: 'more:income', editMode, isMobile, extraCls, bodyHtml,
        footerHtml: `<div class="flex items-center justify-between text-[11px] font-semibold">
          <span class="text-[var(--text-muted)]">Total</span>
          <span class="font-mono tabular-nums text-[var(--text)]">${esc(eur0(cur?.income))}</span>
        </div>`
      });
    }

    case 'equipment-tco': {
      const rows = (hasEquipmentTco && Array.isArray(equipmentTco) ? equipmentTco : [])
        .slice().sort((a, b) => safeNum(b.total_tco) - safeNum(a.total_tco)).slice(0, limit);
      const bodyHtml = !rows.length
        ? '<p class="text-xs text-[var(--text-dim)] py-2">Keine Equipment-Daten erfasst.</p>'
        : `<div class="divide-y divide-[var(--border)]">${rows.map(r => `<div class="flex items-center justify-between gap-2 py-1.5 text-[11px]">
            <span class="text-[var(--text)] truncate">${esc(r.name)}</span>
            <span class="font-mono tabular-nums text-[#38BDF8] shrink-0">${esc(eur0(r.total_tco))}</span>
          </div>`).join('')}</div>`;
      return wrapOvpCard({ id: cardId, title: 'Equipment / TCO', badge: rows.length ? `${rows.length}` : '', openTarget: 'more:equipment', editMode, isMobile, extraCls, bodyHtml });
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
        ? '<p class="text-xs text-[var(--text-dim)] py-2">Keine liquiden Salden.</p>'
        : `<div class="space-y-1.5">${shown.map(a => {
            const isNeg = a.amount < -0.005;
            const isDepot = a.id.startsWith('11') && a.amount > 0;
            const valHtml = isNeg
              ? `<span class="ovp-pill-neg font-mono">${esc(eur0(a.amount))}</span>`
              : `<span class="font-mono tabular-nums font-medium shrink-0 ${isDepot ? 'text-[#2DD4BF]' : 'text-[var(--text)]'}">${esc(eur0(a.amount))}</span>`;
            return `<div class="ovp-acc-row">
              <span class="text-[var(--text)] truncate min-w-0"><span class="font-mono text-[#94A3B8] mr-1.5">${esc(a.id)}</span>${esc(a.name)}</span>
              ${valHtml}
            </div>`;
          }).join('')}</div>`;
      return wrapOvpCard({ id: cardId, title: 'Kontostände', badge: `${shown.length}`, openTarget: 'more:accounts', editMode, isMobile, extraCls, bodyHtml });
    }

    case 'actions-export': {
      const bodyHtml = `<div class="space-y-2" data-lp-stop>
        <button type="button" data-ovp-action="csv-matrix" class="ovp-action-btn"><span>Monatsbericht CSV</span><span class="text-[#94A3B8]">↓</span></button>
        <button type="button" data-ovp-action="csv-docs" class="ovp-action-btn"><span>Belegliste CSV</span><span class="text-[#94A3B8]">↓</span></button>
        <button type="button" data-ovp-action="reload" class="ovp-action-btn text-[var(--text-muted)]"><span>Daten neu laden</span><span class="text-[#94A3B8]">↻</span></button>
      </div>`;
      return wrapOvpCard({
        id: cardId, title: 'Export & Aktionen', badge: `${docsCount || 0} Bel.`,
        openTarget: 'more:export', editMode, isMobile, extraCls, bodyHtml
      });
    }

    default:
      return '';
  }
}

/** Empty-State, falls der Nutzer alle Karten ausgeblendet hat. */
export function renderOvpEmptyState() {
  return `<div class="ovp-surface rounded-2xl p-8 text-center space-y-3 border-dashed">
    <div class="text-base font-medium text-[var(--text)]">Alle Karten sind ausgeblendet</div>
    <p class="text-xs text-[var(--text-muted)]">Blende einzelne Karten wieder ein oder stelle das Standard-Layout für diese Ansicht wieder her.</p>
    <div class="flex flex-wrap justify-center gap-2">
      <button type="button" data-ovp-manage class="px-3.5 py-2 rounded-xl bg-[var(--surface-subtle)] hover:bg-[var(--card-hover)] border border-[var(--border)] text-xs font-medium text-[var(--text)]">Karten verwalten</button>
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

  overlay.innerHTML = `<div class="bg-[var(--card)] border border-[var(--border)] rounded-t-2xl sm:rounded-2xl w-full sm:max-w-md shadow-2xl max-h-[85vh] flex flex-col text-[var(--text)]">
    <div class="flex items-center justify-between gap-2 px-4 py-3 border-b border-[var(--border)]">
      <div>
        <h3 class="text-sm font-semibold">Karten verwalten</h3>
        <p class="text-[11px] text-[var(--text-muted)]">Profil: ${profile === 'mobile' ? 'Mobile (1-spaltig)' : 'Desktop (5-Spalten-Grid)'}</p>
      </div>
      <button type="button" data-ovp-m-close class="w-8 h-8 rounded-lg hover:bg-[var(--card-hover)] text-[var(--text-muted)] hover:text-[var(--text)] text-lg leading-none" aria-label="Schließen">×</button>
    </div>
    <div class="p-3 overflow-y-auto divide-y divide-[var(--border)]">
      ${ordered.map(c => {
        const checked = !hiddenSet.has(c.id);
        return `<label class="flex items-center justify-between gap-3 py-2.5 px-1.5 cursor-pointer hover:bg-[var(--card-hover)] rounded-lg min-h-[44px]">
          <div class="min-w-0">
            <div class="text-sm font-medium text-[var(--text)] truncate">${esc(c.title)}</div>
            <div class="text-[11px] text-[var(--text-muted)] truncate">${esc(c.desc)}</div>
          </div>
          <input type="checkbox" data-ovp-m-toggle="${esc(c.id)}" ${checked ? 'checked' : ''} class="w-4 h-4 accent-[#2DD4BF] shrink-0"/>
        </label>`;
      }).join('')}
    </div>
    <div class="flex items-center justify-between gap-2 px-4 py-3 border-t border-[var(--border)] bg-[var(--surface-subtle)]">
      <button type="button" data-ovp-m-reset class="text-xs text-[#F59E0B] hover:text-amber-300 underline">Standard wiederherstellen</button>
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
