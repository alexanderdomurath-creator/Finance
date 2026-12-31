// dashboardOvp.js – Dichte, anpassbare SAP Fiori Overview Page (OVP) für Desktop (5-Spalten-Grid) & Mobile (1 Spalte).
import { CAT_COLORS, CO2_SECTORS, buildFlowChartDefs, buildDonutDefs, renderSaldoPoint, barGlowStyle, INCOME_BAR_GLOW, tipAttr } from './chartTheme.js?v=20261231-008';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const eur0 = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const pct0 = n => (Number.isFinite(n) ? (n * 100).toLocaleString('de-DE', { maximumFractionDigits: 0 }) + '%' : '–');
const safeNum = n => (Number.isFinite(Number(n)) ? Number(n) : 0);

const LIQUID_ACCOUNT_IDS = new Set(['1010', '1020', '1110', '1120', '1200', '2110']);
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
    ? 'opacity-100 ovp-c-pos'
    : (isMobile ? 'hidden' : 'opacity-0 group-hover/ovp:opacity-100 ovp-txt-dim hover:text-zinc-200');

  const hideBtn = editMode
    ? `<button type="button" data-ovp-hide="${esc(id)}" data-lp-stop title="Karte ausblenden" aria-label="Karte ausblenden" class="ovp-topbar-btn is-icon" style="width:20px;height:20px;font-size:12px">×</button>`
    : '';

  const dragHandle = `<button type="button" data-ovp-handle="${esc(id)}" data-lp-stop title="Zum Umsortieren ziehen" aria-label="Zum Umsortieren ziehen" style="touch-action:none" class="${handleVisibleCls} w-4 h-5 inline-flex items-center justify-center rounded cursor-grab text-[11px] leading-none transition-opacity shrink-0">⋮⋮</button>`;

  const navAttr = (!editMode && openTarget) ? `role="button" tabindex="0" data-ovp-open="${esc(openTarget)}"` : '';
  const cursorCls = (!editMode && openTarget) ? 'cursor-pointer' : '';
  const renderedBadge = badgeHtml || (badge ? `<span class="ovp-badge">${esc(badge)}</span>` : '');

  return `<article data-ovp-card="${esc(id)}" ${navAttr} class="ovp-card ${surfaceCls} ${extraCls} group/ovp transition-colors select-none ${cursorCls} focus:outline-none">
    <div class="flex items-center justify-between gap-1.5 mb-2.5" style="min-height:22px">
      <div class="flex items-center gap-1 min-w-0">
        ${dragHandle}
        <h3 class="ovp-card-title ${alertStyle ? 'ovp-card-title-alert' : ''}">${esc(title)}</h3>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        ${headerExtra}
        ${renderedBadge}
        ${hideBtn}
      </div>
    </div>
    <div class="ovp-card-body">${bodyHtml}</div>
    ${footerHtml ? `<div class="ovp-card-footer">${footerHtml}</div>` : ''}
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
        ? '<span class="text-[11px] ovp-txt-dim">kein Vormonat</span>'
        : Math.abs(delta) < 0.005
          ? '<span class="text-[11px] ovp-txt-muted">± 0 €</span>'
          : `<span class="inline-flex items-center gap-1 text-[11px] font-medium font-mono tabular-nums ${delta > 0 ? 'ovp-c-pos' : 'ovp-c-neg'}">${delta > 0 ? '↗ +' : '↘ −'}${esc(eur0(Math.abs(delta)))}</span> <span class="text-[11px] ovp-txt-muted">vs. VM${pctDelta != null ? ` (${pctDelta >= 0 ? '+' : ''}${pctDelta.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%)` : ''}</span>`;
      const inc = safeNum(cur?.income), exp = safeNum(cur?.expense), net = safeNum(cur?.net);
      const netSign = net > 0 ? '+' : (net < 0 ? '−' : '');
      const savingsRate = inc > 0 ? net / inc : null;
      const toggle = hasRealAssets ? `<div class="ovp-seg-group" data-lp-stop>
        <button type="button" data-nw-mode="liquid" class="ovp-seg-btn-xs ${!showTotalNw ? 'is-active' : ''}">Liq.</button>
        <button type="button" data-nw-mode="total" class="ovp-seg-btn-xs ${showTotalNw ? 'is-active' : ''}">Ges.</button>
      </div>` : '';
      const b = nwBuckets || { liquid1000: 0, depot1100: 0, assets1500: 0, debt2100: 0 };
      const structItems = [
        { label: 'Liq.', val: b.liquid1000, color: '#2DD4BF' },
        { label: 'Dep.', val: b.depot1100,  color: '#38BDF8' },
        ...(b.assets1500 > 0 ? [{ label: 'Sach.', val: b.assets1500, color: '#A78BFA' }] : []),
        ...(b.debt2100 > 0 ? [{ label: 'Sch.', val: b.debt2100, color: '#818CF8' }] : [])
      ].filter(x => x.val > 0.005);
      const structSum = structItems.reduce((s, x) => s + x.val, 0) || 1;
      const structBarHtml = structItems.length ? `<div>
        <div class="ovp-bar-track-lg flex" style="gap:2px">${structItems.map(x => {
          const share = x.val / structSum;
          const glow = x.color === '#2DD4BF' ? 'box-shadow:0 0 8px rgba(45,212,191,0.28);' : (x.color === '#38BDF8' ? 'box-shadow:0 0 8px rgba(56,189,248,0.25);' : '');
          const labelFull = x.label === 'Liq.' ? 'Liquide Mittel' : x.label === 'Dep.' ? 'Depot' : x.label === 'Sach.' ? 'Sachwerte' : x.label === 'Sch.' ? 'Schulden' : x.label;
          const tip = tipAttr({ title: labelFull, badge: pct0(share), rows: [{ label: 'Betrag', value: eur(x.val), color: x.color }] });
          return `<div ${tip} style="width:${(share * 100).toFixed(1)}%;background-color:${x.color};${glow}" class="h-full first:rounded-l-full last:rounded-r-full cursor-default"></div>`;
        }).join('')}</div>
        <div class="ovp-nw-legend">
          ${structItems.map(x => `<span class="ovp-nw-legend-item"><i class="ovp-dot" style="background-color:${x.color}"></i>${esc(x.label)}</span>`).join('')}
        </div>
      </div>` : '';
      return wrapOvpCard({
        id: cardId, title: nwLabel, headerExtra: toggle, openTarget: 'wealth', editMode, isMobile, heroStyle: true, extraCls,
        bodyHtml: `<div class="flex flex-col gap-3">
          <div>
            <div class="ovp-nw-amount font-mono ${val < 0 ? 'is-neg' : ''}" style="${val >= 0 ? 'text-shadow:0 0 24px rgba(45,212,191,0.18)' : ''}">${esc(eur(val))}</div>
            <div class="mt-1.5 flex flex-wrap items-center gap-1.5">${deltaHtml}</div>
          </div>
          ${structBarHtml}
        </div>`,
        footerHtml: `<div class="space-y-1.5 text-[11px]">
          <div class="flex justify-between gap-2"><span class="ovp-txt-muted">Einnahmen</span><span class="font-mono tabular-nums ovp-txt">${esc(eur0(inc))}</span></div>
          <div class="flex justify-between gap-2"><span class="ovp-txt-muted">Ausgaben</span><span class="font-mono tabular-nums ovp-txt">${esc(eur0(exp))}</span></div>
          <div class="pt-1.5 mt-1 border-t border-zinc-800 flex justify-between gap-2 font-semibold"><span class="ovp-txt-muted">Netto-Saldo${savingsRate != null ? ` <span class="font-normal">(${esc(pct0(savingsRate))})</span>` : ''}</span><span class="font-mono tabular-nums ${net >= 0 ? 'ovp-c-pos' : 'ovp-c-neg'}">${netSign}${esc(eur0(Math.abs(net)))}</span></div>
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
        const tipRows = [{ label: 'Ist-Wert', value: eur(r.val), color: r.color, tone: r.val < -0.005 ? 'neg' : (r.base ? 'pos' : undefined) }];
        if (share != null) tipRows.push({ label: 'Anteil', value: r.base ? (inc > 0 ? '100%' : '–') : pct0(share) });
        if (r.avg != null) tipRows.push({ label: 'Ø 6 Monate', value: eur(r.avg) });
        if (avgDiff != null) tipRows.push({ label: 'Delta vs. Ø6M', value: `${avgDiff >= 0 ? '+' : '−'}${eur(Math.abs(avgDiff))}`, tone: avgDiff >= 0 ? 'pos' : 'neg' });
        const tip = tipAttr({ title: r.label, rows: tipRows });
        return `<div class="space-y-1 cursor-default" ${tip}>
          <div class="ovp-db-grid">
            <span class="ovp-txt truncate">${esc(r.label)}</span>
            <span class="font-mono tabular-nums text-right ${r.val < -0.005 ? 'ovp-c-neg' : 'ovp-txt'}">${esc(eur0(r.val))}</span>
            <span class="font-mono tabular-nums text-right ovp-txt-muted">${r.base ? (inc > 0 ? '100%' : '–') : pct0(share)}</span>
          </div>
          <div class="ovp-bar-track">
            <div class="h-full rounded-full" style="width:${w.toFixed(1)}%;background-color:${r.color};${barGlowStyle(r.color)}"></div>
            ${markerLeft != null ? `<span class="ovp-bar-marker" style="left:${markerLeft.toFixed(1)}%" title="${esc(avgTip)}"></span>` : ''}
          </div>
          ${avgDiff != null ? `<div class="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums leading-tight">
            <span class="ovp-txt-muted">Ø6M: ${esc(eur0(r.avg))}</span>
            <span class="${avgDiff >= 0 ? 'ovp-c-pos' : 'ovp-c-neg'}">${avgDiff >= 0 ? '+' : '−'}${esc(eur0(Math.abs(avgDiff)))}</span>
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

      let chartHtml = '<div class="ovp-hero-chart-box flex items-center justify-center text-xs ovp-txt-dim">Keine Monatsdaten</div>';
      if (hasData && current) {
        const W = 320, H = 190, pt = 12, pb = 22, padX = 4;
        const innerW = W - padX * 2;
        const slotW = innerW / recent.length;
        const y = v => pt + (H - pt - pb) * (1 - Math.max(0, v) / maxVal);
        const minNet = Math.min(0, ...recent.map(s => safeNum(s.net)));
        const maxNet = Math.max(maxVal * 0.45, ...recent.map(s => safeNum(s.net)));
        const netSpan = Math.max(1, maxNet - minNet);
        const yNet = v => pt + (H - pt - pb) * (1 - (v - minNet) / netSpan);
        const avgY = y(avgExp);
        const netPts = recent.map((s, idx) => `${(padX + idx * slotW + slotW / 2).toFixed(1)},${yNet(safeNum(s.net)).toFixed(1)}`).join(' ');
        const firstX = (padX + slotW / 2).toFixed(1);
        const lastX = (padX + (recent.length - 1) * slotW + slotW / 2).toFixed(1);
        const netAreaPts = `${firstX},${H - pb} ${netPts} ${lastX},${H - pb}`;
        const uid = `mf-${isMobile ? 'm' : 'd'}`;
        chartHtml = `<div class="ovp-hero-chart-box"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMax meet" overflow="visible" aria-hidden="true">
          ${buildFlowChartDefs(uid)}
          <line x1="${padX}" y1="${H - pb}" x2="${W - padX}" y2="${H - pb}" stroke="#1E2633" stroke-width="1"/>
          ${avgExp > 0 ? `<line x1="${padX}" y1="${avgY.toFixed(1)}" x2="${W - padX}" y2="${avgY.toFixed(1)}" stroke="#64748B" stroke-width="1" stroke-dasharray="3 3" opacity="0.4"/>` : ''}
          ${recent.map((s, idx) => {
            const isCur = idx === recent.length - 1;
            const cx = padX + idx * slotW + slotW / 2;
            const bw = recent.length <= 4 ? (isCur ? 28 : 24) : (isCur ? 22 : 19);
            const incH = Math.max(s.income > 0 ? 5 : 0, H - pb - y(s.income));
            const expH = Math.max(s.expense > 0 ? 5 : 0, H - pb - y(s.expense));
            const net = safeNum(s.net);
            const tip = tipAttr({
              title: `${monthShort(s.month)} ${String(s.month || '').slice(0, 4)}`.trim(),
              rows: [
                { label: 'Einnahmen', value: eur(s.income), color: '#2DD4BF' },
                { label: 'Ausgaben', value: eur(s.expense), color: '#64748B' },
                { label: 'Netto-Saldo', value: `${net > 0 ? '+' : ''}${eur(net)}`, color: '#38BDF8', tone: net >= 0 ? 'pos' : 'neg' }
              ]
            });
            return `<g opacity="${isCur ? 1 : 0.85}" class="cursor-pointer" ${tip}>
              <rect x="${(padX + idx * slotW).toFixed(1)}" y="${pt - 6}" width="${slotW.toFixed(1)}" height="${H - pt + 6}" fill="transparent"/>
              <rect x="${(cx - bw - 1.5).toFixed(1)}" y="${(H - pb - incH).toFixed(1)}" width="${bw}" height="${incH.toFixed(1)}" rx="4.5" fill="url(#${uid}-inc)" style="${INCOME_BAR_GLOW}"/>
              <rect x="${(cx + 1.5).toFixed(1)}" y="${(H - pb - expH).toFixed(1)}" width="${bw}" height="${expH.toFixed(1)}" rx="4" fill="url(#${uid}-exp)" stroke="rgba(148,163,184,0.25)" stroke-width="1"/>
              <text x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle" font-size="11" font-weight="${isCur ? '600' : '400'}" fill="${isCur ? '#F1F5F9' : '#94A3B8'}">${esc(monthShort(s.month))}</text>
            </g>`;
          }).join('')}
          <polygon points="${netAreaPts}" fill="url(#${uid}-area)"/>
          <polyline fill="none" stroke="#38BDF8" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" points="${netPts}" filter="url(#${uid}-glow)"/>
          ${recent.map((s, idx) => renderSaldoPoint({
            cx: padX + idx * slotW + slotW / 2,
            cy: yNet(safeNum(s.net)),
            isActive: idx === recent.length - 1,
            isNeg: safeNum(s.net) < 0
          })).join('')}
        </svg></div>`;
      }
      const net = safeNum(current?.net);
      return wrapOvpCard({
        id: cardId, title: 'Einnahmen & Ausgaben', badge: isMobile ? '4M' : '6M · Ø', openTarget: 'monthly', editMode, isMobile, extraCls,
        bodyHtml: chartHtml,
        footerHtml: `<div class="ovp-flow-legend">
          <span class="ovp-flow-legend-item"><i class="ovp-dot" style="background-color:#2DD4BF"></i>Einnahmen <strong class="font-mono ovp-txt">${esc(eur0(current?.income))}</strong></span>
          <span class="ovp-flow-legend-item"><i class="ovp-dot" style="background-color:#64748B"></i>Ausgaben <strong class="font-mono ovp-txt">${esc(eur0(current?.expense))}</strong></span>
          <span class="ovp-flow-legend-item"><i class="ovp-swatch-line" style="background-color:#38BDF8"></i>Saldo <strong class="font-mono ${net >= 0 ? 'ovp-c-pos' : 'ovp-c-neg'}">${net > 0 ? '+' : ''}${esc(eur0(net))}</strong></span>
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
          <span class="truncate min-w-0 flex items-center gap-1.5">${it.date ? `<span class="font-mono ovp-txt-muted shrink-0">${esc(it.date)}</span>` : ''}<span class="truncate ovp-txt">${esc(it.label)}</span></span>
          <span class="font-mono font-semibold tabular-nums shrink-0 ovp-c-neg">${esc(eur0(-Math.abs(it.amount)))}</span>
        </button>`).join('')}
      </div>` : '';

      return wrapOvpCard({
        id: cardId, title: 'Klärungsposten',
        badgeHtml: isAlert ? `<span class="ovp-badge-open">${totalOpen} offen</span>` : '<span class="ovp-badge-ok">OK</span>',
        openTarget: 'clearing', editMode, isMobile, alertStyle: isAlert, extraCls,
        bodyHtml: isAlert
          ? `<div class="flex items-baseline justify-between gap-2">
               <div class="text-2xl font-mono font-semibold ovp-c-warn tabular-nums leading-none">${totalOpen}</div>
               <div class="text-[11px] ovp-txt-muted text-right font-mono tabular-nums leading-snug">
                 ${c4990 ? `<div>4990: ${c4990}× (${esc(eur0(s4990))})</div>` : ''}
                 ${c1900 ? `<div>1900: ${c1900}× (${esc(eur0(s1900))})</div>` : ''}
               </div>
             </div>
             ${topHtml}`
          : `<div class="flex items-center gap-2 py-2 text-xs ovp-txt-muted"><span class="ovp-dot" style="background-color:#2DD4BF"></span>Alles geklärt (4990 &amp; 1900 = 0)</div>`,
        footerHtml: isAlert
          ? `<span class="ovp-clearing-cta">Jetzt klären →</span>`
          : `<span class="text-[11px] font-medium ovp-txt-muted">Zum Journal →</span>`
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
      const toggle = `<div class="ovp-seg-group" data-lp-stop>
        <button type="button" data-lp-co-mode="io" class="ovp-seg-btn-xs ${isIO ? 'is-active' : ''}">IA</button>
        <button type="button" data-lp-co-mode="cc" class="ovp-seg-btn-xs ${!isIO ? 'is-active' : ''}">KSt</button>
      </div>`;
      const bodyHtml = !hasCo
        ? '<p class="text-xs ovp-txt-dim py-2">CO-Modul nicht aktiv.</p>'
        : !filtered.length
          ? `<p class="text-xs ovp-txt-dim py-2">Keine bebuchten ${isIO ? 'Aufträge' : 'Kostenstellen'}.</p>`
          : `<div class="space-y-3">${filtered.map((r, idx) => {
              const segSum = r.segs.reduce((s, x) => s + x.amount, 0) || r.displayVal || 1;
              const barW = Math.min(100, Math.max(4, (r.displayVal / maxVal) * 100));
              const fallbackColor = CAT_COLORS[idx % CAT_COLORS.length];
              const segs = r.segs.length
                ? r.segs.map((s, si) => {
                    const col = CAT_COLORS[si % CAT_COLORS.length];
                    const share = s.amount / segSum;
                    const tip = tipAttr({
                      title: r.name,
                      badge: r.count ? `${r.count}×` : undefined,
                      rows: [
                        { label: s.label, value: eur(s.amount), color: col },
                        { label: 'Anteil am Objekt', value: pct0(share) },
                        { label: 'Gesamt', value: eur(r.displayVal) }
                      ]
                    });
                    return `<div ${tip} style="width:${(share * 100).toFixed(1)}%;background-color:${col};${barGlowStyle(col)}" class="h-full first:rounded-l-full last:rounded-r-full"></div>`;
                  }).join('')
                : `<div style="width:100%;background-color:${fallbackColor}" class="h-full rounded-full"></div>`;
              const topSeg = r.segs[0];
              const hasBudget = r.budget != null && safeNum(r.budget) > 0;
              const budRatio = hasBudget ? safeNum(r.ist) / safeNum(r.budget) : null;
              const budCls = budRatio > 1 ? 'is-over' : budRatio > 0.8 ? 'is-warn' : 'is-ok';
              const budBadge = hasBudget
                ? `<span class="ovp-bud-pill ${budCls}" title="Budget: ${esc(eur0(r.budget))}">${esc(pct0(budRatio))} B</span>`
                : '';
              return `<button type="button" data-lp-co-id="${esc(r.id)}" data-lp-stop class="w-full text-left hover:bg-zinc-800/40 rounded-lg px-1.5 -mx-1.5 py-1 transition-colors">
                <div class="flex justify-between items-center gap-2 text-[12px] mb-1">
                  <span class="ovp-txt truncate flex items-center gap-1.5 min-w-0"><span class="truncate">${esc(r.name)}</span>${budBadge}</span>
                  <span class="font-mono ovp-txt tabular-nums shrink-0">${esc(eur0(r.displayVal))}</span>
                </div>
                <div class="ovp-bar-track-lg"><div class="h-full flex" style="width:${barW.toFixed(1)}%">${segs}</div></div>
                ${(topSeg || r.count) ? `<div class="flex items-center justify-between text-[11px] ovp-txt-muted mt-1"><span class="truncate">${esc(topSeg?.label || '')}${topSeg ? ` ${esc(pct0(topSeg.amount / segSum))}` : ''}</span><span class="font-mono shrink-0">${r.count ? `${r.count}×` : ''}</span></div>` : ''}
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
        ? '<p class="text-xs ovp-txt-dim py-2">Keine Ausgaben im Zeitraum.</p>'
        : `<div class="space-y-2.5">${items.map((c, idx) => {
            const share = Math.max(0, safeNum(c.amount)) / totalExp;
            const col = catPalette[idx % catPalette.length];
            const tipRows = [
              { label: 'Betrag', value: eur(c.amount), color: col },
              { label: 'Anteil', value: pct0(share) }
            ];
            if (c.count) tipRows.push({ label: 'Buchungen', value: `${c.count}×` });
            return `<div class="space-y-1 cursor-default" ${tipAttr({ title: c.name, rows: tipRows })}>
              <div class="flex justify-between gap-2 text-[11px]">
                <span class="ovp-txt truncate">${esc(c.name)}</span>
                <span class="font-mono tabular-nums ovp-txt shrink-0">${esc(eur0(c.amount))} <span class="ovp-txt-muted ml-1">${esc(pct0(share))}</span></span>
              </div>
              <div class="ovp-bar-track"><div class="h-full rounded-full" style="width:${Math.min(100, Math.max(3, share * 100)).toFixed(1)}%;background-color:${col};${barGlowStyle(col)}"></div></div>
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
      const r = 40, cx = 50, cy = 50, circ = 2 * Math.PI * r;
      const strokeW = 11;
      const uid = `co2-${isMobile ? 'm' : 'd'}`;
      const gapLen = secRows.length > 1 ? 1.2 : 0;
      const visualRows = (() => {
        if (!secTotal || secRows.length <= 1) return secRows.map(s => ({ ...s, visualRatio: secTotal > 0 ? 1 : 0 }));
        const minVisualRatio = Math.min(0.04, 0.4 / secRows.length);
        const ratios = secRows.map(s => s.kg / secTotal);
        let deficit = 0;
        const boosted = ratios.map(rat => {
          if (rat < minVisualRatio) { deficit += (minVisualRatio - rat); return minVisualRatio; }
          return rat;
        });
        if (deficit > 0) {
          const donorIdx = boosted.reduce((best, val, i) => (val > boosted[best] ? i : best), 0);
          boosted[donorIdx] = Math.max(minVisualRatio, boosted[donorIdx] - deficit);
        }
        return secRows.map((s, i) => ({ ...s, visualRatio: boosted[i] }));
      })();
      const makeArcs = (withTips, width) => {
        if (secTotal <= 0) return '';
        let offset = 0;
        return visualRows.map(s => {
          const rawLen = s.visualRatio * circ;
          const len = Math.max(0, rawLen - gapLen);
          const share = secTotal > 0 ? s.kg / secTotal : 0;
          const tip = withTips ? ` data-co2-seg="${esc(s.id)}" ${tipAttr({
            title: s.label,
            badge: (share * 100).toLocaleString('de-DE', { minimumFractionDigits: share < 0.01 ? 2 : 1, maximumFractionDigits: share < 0.01 ? 2 : 1 }) + ' %',
            rows: [
              { label: 'Ausstoß', value: fmtCo2(s.kg), color: s.color },
              { label: 'Gesamt CO₂e', value: fmtCo2(secTotal) }
            ],
            note: cSum.count ? `${cSum.count} Einträge in der Periode` : undefined
          })}` : '';
          const svg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="url(#${uid}-${s.id})" stroke-width="${width}" stroke-linecap="butt" stroke-dasharray="${len.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"${tip}${withTips ? ' class="cursor-pointer"' : ''}></circle>`;
          offset += rawLen;
          return svg;
        }).join('');
      };
      const glowArcs = makeArcs(false, strokeW + 2);
      const sharpArcs = secTotal > 0 ? makeArcs(true, strokeW) : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#1E2633" stroke-width="${strokeW}"/>`;
      const bodyHtml = !hasCarbon
        ? '<p class="text-xs ovp-txt-dim py-2">CO₂e-Tabelle nicht verfügbar.</p>'
        : secTotal <= 0
          ? `<div class="flex items-center justify-between py-2 text-xs ovp-txt-dim"><span>Keine CO₂e-Buchungen in dieser Periode.</span></div>`
          : `<div class="flex items-center gap-3.5" data-co2-donut>
              <div class="ovp-hero-donut-box relative p-1" style="overflow:visible">
                <svg viewBox="0 0 100 100" overflow="visible" class="w-full h-full" aria-hidden="true">
                  ${buildDonutDefs(uid, secRows)}
                  <circle cx="${cx}" cy="${cy}" r="${r - strokeW / 2}" fill="url(#${uid}-center-glow)"/>
                  <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#1E2633" stroke-width="${strokeW}"/>
                  <g filter="url(#${uid}-neon)" opacity="0.40">${glowArcs}</g>
                  <g>${sharpArcs}</g>
                </svg>
                <div class="absolute inset-0 flex flex-col items-center justify-center pointer-events-none px-3 text-center">
                  <span class="text-[14px] font-mono font-bold ovp-txt leading-tight whitespace-nowrap">${esc(fmtCo2(cSum.total))}</span>
                  <span class="text-[10px] ovp-txt-muted mt-0.5 leading-none">CO₂e</span>
                </div>
              </div>
              <div class="flex-1 min-w-0 space-y-2">
                ${secRows.slice(0, isMobile ? 3 : 4).map(s => {
                  const share = s.kg / secTotal;
                  const pctStr = (share * 100).toLocaleString('de-DE', { minimumFractionDigits: share < 0.01 ? 2 : 1, maximumFractionDigits: share < 0.01 ? 2 : 1 }) + ' %';
                  const barTip = tipAttr({
                    title: s.label,
                    badge: pctStr,
                    rows: [
                      { label: 'Ausstoß', value: fmtCo2(s.kg), color: s.color },
                      { label: 'Gesamt CO₂e', value: fmtCo2(secTotal) }
                    ],
                    note: cSum.count ? `${cSum.count} Einträge in der Periode` : undefined
                  });
                  return `<div class="space-y-0.5 cursor-pointer" data-co2-seg="${esc(s.id)}" ${barTip}>
                    <div class="flex items-center justify-between gap-1.5 text-[11px]">
                      <span class="flex items-center gap-1.5 min-w-0 ovp-txt"><i class="ovp-dot" style="background-color:${s.color}"></i><span class="truncate">${esc(s.label)}</span></span>
                      <span class="font-mono tabular-nums ovp-txt shrink-0">${esc(fmtCo2(s.kg))}</span>
                    </div>
                    <div class="ovp-bar-track"><div class="h-full rounded-full" style="width:${Math.min(100, Math.max(4, share * 100)).toFixed(1)}%;background-color:${s.color}"></div></div>
                  </div>`;
                }).join('')}
              </div>
            </div>`;
      return wrapOvpCard({
        id: cardId, title: 'CO₂e-Fußabdruck', badge: cSum.count ? `${cSum.count} Eintr.` : (range?.label || ''),
        openTarget: 'tab:co2', editMode, isMobile, extraCls, bodyHtml
      });
    }

    case 'top-merchants': {
      const items = (cur?.byMerchant || []).slice(0, limit);
      const bodyHtml = !items.length
        ? '<p class="text-xs ovp-txt-dim py-2">Keine Händlerbuchungen.</p>'
        : `<div>${items.map(m => `<div class="ovp-merchant-row">
            <span class="ovp-txt truncate min-w-0">${esc(m.name)} <span class="ovp-txt-muted font-mono">(${m.count}×)</span></span>
            <span class="font-mono tabular-nums ovp-txt shrink-0">${esc(eur0(m.amount))}</span>
          </div>`).join('')}</div>`;
      return wrapOvpCard({ id: cardId, title: 'Top-Händler', badge: `Top ${items.length}`, openTarget: 'more:merchants', editMode, isMobile, extraCls, bodyHtml });
    }

    case 'income': {
      const items = (cur?.incomeByCategory || []).filter(c => !(hideSal && window.FinPrivacy?.isSalaryAccount(c.id, c.name))).slice(0, limit);
      const bodyHtml = !items.length
        ? '<p class="text-xs ovp-txt-dim py-2">Keine sichtbaren Einnahmen.</p>'
        : `<div>${items.map(c => `<div class="ovp-merchant-row">
            <span class="ovp-txt truncate min-w-0"><span class="font-mono ovp-txt-muted mr-1.5">${esc(c.id)}</span>${esc(c.name)}</span>
            <span class="font-mono tabular-nums ovp-c-pos shrink-0">${esc(eur0(c.amount))}</span>
          </div>`).join('')}</div>`;
      return wrapOvpCard({
        id: cardId, title: 'Einnahmen (3xxx)', badge: esc(eur0(cur?.income)), openTarget: 'more:income', editMode, isMobile, extraCls, bodyHtml,
        footerHtml: `<div class="flex items-center justify-between text-[11px] font-semibold">
          <span class="ovp-txt-muted">Total</span>
          <span class="font-mono tabular-nums ovp-txt">${esc(eur0(cur?.income))}</span>
        </div>`
      });
    }

    case 'equipment-tco': {
      const rows = (hasEquipmentTco && Array.isArray(equipmentTco) ? equipmentTco : [])
        .slice().sort((a, b) => safeNum(b.total_tco) - safeNum(a.total_tco)).slice(0, limit);
      const bodyHtml = !rows.length
        ? '<p class="text-xs ovp-txt-dim py-2">Keine Equipment-Daten erfasst.</p>'
        : `<div>${rows.map(r => `<div class="ovp-merchant-row">
            <span class="ovp-txt truncate min-w-0">${esc(r.name)}</span>
            <span class="font-mono tabular-nums ovp-c-sky shrink-0">${esc(eur0(r.total_tco))}</span>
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
        ? '<p class="text-xs ovp-txt-dim py-2">Keine liquiden Salden.</p>'
        : `<div class="space-y-1.5">${shown.map(a => {
            const isNeg = a.amount < -0.005;
            const isDepot = a.id.startsWith('11') && a.amount > 0;
            const valHtml = isNeg
              ? `<span class="ovp-pill-neg font-mono">${esc(eur0(a.amount))}</span>`
              : `<span class="font-mono tabular-nums font-medium shrink-0 ${isDepot ? 'ovp-c-pos' : 'ovp-txt'}">${esc(eur0(a.amount))}</span>`;
            return `<div class="ovp-acc-row">
              <span class="ovp-txt truncate min-w-0"><span class="font-mono ovp-txt-muted mr-1.5">${esc(a.id)}</span>${esc(a.name)}</span>
              ${valHtml}
            </div>`;
          }).join('')}</div>`;
      return wrapOvpCard({ id: cardId, title: 'Kontostände', badge: `${shown.length}`, openTarget: 'more:accounts', editMode, isMobile, extraCls, bodyHtml });
    }

    case 'actions-export': {
      const bodyHtml = `<div class="space-y-2" data-lp-stop>
        <button type="button" data-ovp-action="csv-matrix" class="ovp-action-btn"><span>Monatsbericht CSV</span><span class="ovp-txt-muted">↓</span></button>
        <button type="button" data-ovp-action="csv-docs" class="ovp-action-btn"><span>Belegliste CSV</span><span class="ovp-txt-muted">↓</span></button>
        <button type="button" data-ovp-action="reload" class="ovp-action-btn ovp-txt-muted"><span>Daten neu laden</span><span class="ovp-txt-muted">↻</span></button>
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
  return `<div class="ovp-surface p-8 text-center space-y-3" style="border-style:dashed">
    <div class="text-base font-medium ovp-txt">Alle Karten sind ausgeblendet</div>
    <p class="text-xs ovp-txt-muted">Blende einzelne Karten wieder ein oder stelle das Standard-Layout für diese Ansicht wieder her.</p>
    <div class="flex flex-wrap justify-center gap-2">
      <button type="button" data-ovp-manage class="ovp-topbar-btn">Karten verwalten</button>
      <button type="button" data-ovp-reset class="ovp-seg-btn is-active" style="padding:0.45rem 0.9rem">Standard wiederherstellen</button>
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

  overlay.innerHTML = `<div class="ovp-surface w-full sm:max-w-md shadow-2xl max-h-[85vh] flex flex-col ovp-txt" style="border-radius:1rem">
    <div class="flex items-center justify-between gap-2 px-4 py-3 border-b border-zinc-800">
      <div>
        <h3 class="text-sm font-semibold">Karten verwalten</h3>
        <p class="text-[11px] ovp-txt-muted">Profil: ${profile === 'mobile' ? 'Mobile (1-spaltig)' : 'Desktop (5-Spalten-Grid)'}</p>
      </div>
      <button type="button" data-ovp-m-close class="ovp-topbar-btn is-icon" aria-label="Schließen">×</button>
    </div>
    <div class="p-3 overflow-y-auto divide-y divide-zinc-800/70">
      ${ordered.map(c => {
        const checked = !hiddenSet.has(c.id);
        return `<label class="flex items-center justify-between gap-3 py-2.5 px-1.5 cursor-pointer hover:bg-zinc-800/40 rounded-lg" style="min-height:44px">
          <div class="min-w-0">
            <div class="text-sm font-medium ovp-txt truncate">${esc(c.title)}</div>
            <div class="text-[11px] ovp-txt-muted truncate">${esc(c.desc)}</div>
          </div>
          <input type="checkbox" data-ovp-m-toggle="${esc(c.id)}" ${checked ? 'checked' : ''} style="accent-color:#2DD4BF;width:16px;height:16px" class="shrink-0"/>
        </label>`;
      }).join('')}
    </div>
    <div class="flex items-center justify-between gap-2 px-4 py-3 border-t border-zinc-800">
      <button type="button" data-ovp-m-reset class="text-xs ovp-c-warn underline">Standard wiederherstellen</button>
      <button type="button" data-ovp-m-close class="ovp-seg-btn is-active" style="padding:0.4rem 0.9rem">Fertig</button>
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
