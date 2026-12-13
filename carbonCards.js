// carbonCards.js – Chart- & Aufschlüsselungskarten für carbonView.js
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const numFmt = (n, d = 1) => Number(n || 0).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const fmtCo2 = kg => Math.abs(Number(kg || 0)) >= 1000 ? `${numFmt(Number(kg) / 1000, 2)} t` : `${numFmt(kg, 1)} kg`;

const SECTOR_COLORS = {
  mobility: { hex: '#38bdf8', bg: 'bg-sky-400', text: 'text-sky-300' },
  housing: { hex: '#f59e0b', bg: 'bg-amber-500', text: 'text-amber-300' },
  nutrition: { hex: '#10b981', bg: 'bg-emerald-500', text: 'text-emerald-300' },
  consumption: { hex: '#a78bfa', bg: 'bg-violet-400', text: 'text-violet-300' }
};

export const SOURCE_BADGES = {
  amber_inventory: { short: 'Amber', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  finance_import: { short: 'Bank', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' },
  manual_travel: { short: 'Manuell', cls: 'bg-zinc-800 text-zinc-300 border-zinc-700' },
  reconciliation: { short: 'Abgleich', cls: 'bg-violet-500/15 text-violet-300 border-violet-500/30' }
};

export const carbonCardMixins = {
  renderChartLegend() {
    if (this.chartMode === 'status') {
      return `<div class="flex gap-3 text-zinc-400">
        <span class="flex items-center gap-1"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-emerald-500"></i>verified</span>
        <span class="flex items-center gap-1"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-amber-500"></i>estimated</span>
      </div>`;
    }
    return `<div class="flex flex-wrap gap-x-2.5 gap-y-1 text-[11px] sm:text-xs text-zinc-400">
      <span class="flex items-center gap-1"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-sky-400"></i>Mobilität</span>
      <span class="flex items-center gap-1"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-amber-500"></i>Wohnen</span>
      <span class="flex items-center gap-1"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-emerald-500"></i>Ernährung</span>
      <span class="flex items-center gap-1"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-violet-400"></i>Konsum</span>
    </div>`;
  },

  renderChart(series, range, rel = null) {
    const R = window.FinReport;
    const C = window.FinCarbon;
    const total = series.reduce((a, s) => a + s.grossKg, 0);
    if (!series.length || total === 0) {
      return '<p class="text-sm text-zinc-500 py-6 text-center">Noch keine CO₂e-Buchungen im Zeitraum.</p>';
    }
    const avgMonthlyKg = rel && Number.isFinite(Number(rel.avgMonthlyKg)) ? Number(rel.avgMonthlyKg) : null;
    const max = Math.max(10, ...series.map(s => s.grossKg), avgMonthlyKg > 0 ? avgMonthlyKg : 0);
    const W = 640, H = 225, pl = 10, pr = 10, pt = 14, pb = 28;
    const bw = (W - pl - pr) / series.length;
    const y = v => pt + (H - pt - pb) * (1 - Math.max(0, v) / max);
    const inRange = m => m >= range.fromMonth && m <= range.toMonth;
    const monthlyBudget = Math.round((C.TARGET_15C_TONS * 1000) / 12);

    const bars = series.map((s, i) => {
      const x = pl + i * bw;
      const w = Math.max(6, Math.min(36, bw * 0.6));
      const bx = x + (bw - w) / 2;
      const o = inRange(s.month) ? 1 : 0.35;

      const segments = this.chartMode === 'status'
        ? [
            { val: Math.max(0, s.verifiedKg), color: '#10b981', label: 'Verifiziert' },
            { val: Math.max(0, s.estimatedKg), color: '#f59e0b', label: 'Geschätzt' }
          ]
        : [
            { val: s.bySector.mobility, color: SECTOR_COLORS.mobility.hex, label: 'Mobilität' },
            { val: s.bySector.housing, color: SECTOR_COLORS.housing.hex, label: 'Wohnen' },
            { val: s.bySector.nutrition, color: SECTOR_COLORS.nutrition.hex, label: 'Ernährung' },
            { val: s.bySector.consumption, color: SECTOR_COLORS.consumption.hex, label: 'Konsum' }
          ];

      let curTop = H - pb;
      const rects = segments.filter(seg => seg.val > 0).map(seg => {
        const segH = (H - pt - pb) * (seg.val / max);
        curTop -= segH;
        return `<rect x="${bx.toFixed(1)}" y="${curTop.toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(1.5, segH).toFixed(1)}" rx="2" fill="${seg.color}"/>`;
      }).join('');

      const tipLines = [
        `Brutto: ${numFmt(s.grossKg, 1)} kg`,
        s.offsetKg > 0 ? `Offset: −${numFmt(s.offsetKg, 1)} kg` : null,
        `Netto: ${numFmt(s.netKg, 1)} kg (${s.count} Buch.)`,
        ...segments.filter(seg => seg.val > 0).map(seg => `${seg.label}: ${numFmt(seg.val, 1)} kg`)
      ].filter(Boolean).join('||');

      return `<g opacity="${o}" class="group/bar cursor-pointer sm:cursor-default" data-c-tip-title="${esc(R.monthLabel(s.month))}" data-c-tip-lines="${esc(tipLines)}">
        <rect x="${x.toFixed(1)}" y="${pt}" width="${bw.toFixed(1)}" height="${H - pt - pb}" rx="3" fill="#27272a" class="opacity-0 group-hover/bar:opacity-40 transition-opacity"/>
        ${rects}
        <text x="${(x + bw / 2).toFixed(1)}" y="${H - 9}" text-anchor="middle" font-size="${series.length > 18 ? 9.5 : 11}" fill="#a1a1aa">${R.monthShort(s.month)}${s.month.endsWith('-01') || i === 0 ? ' ' + s.month.slice(2, 4) : ''}</text>
      </g>`;
    }).join('');

    const gridV = [0.5, 1].map(f => `<line x1="${pl}" x2="${W - pr}" y1="${y(max * f).toFixed(1)}" y2="${y(max * f).toFixed(1)}" stroke="#27272a" stroke-dasharray="3 3"/>
      <text x="${W - pr}" y="${(y(max * f) - 4).toFixed(1)}" text-anchor="end" font-size="10.5" fill="#71717a" paint-order="stroke" stroke="#18181b" stroke-width="3" stroke-linejoin="round">${numFmt(max * f, 0)} kg</text>`).join('');

    const budgetLine = monthlyBudget <= max
      ? `<line x1="${pl}" x2="${W - pr}" y1="${y(monthlyBudget).toFixed(1)}" y2="${y(monthlyBudget).toFixed(1)}" stroke="#10b981" stroke-opacity="0.55" stroke-dasharray="4 3" pointer-events="none"/>
         <text x="${pl + 2}" y="${(y(monthlyBudget) - 4).toFixed(1)}" font-size="10.5" fill="#10b981" paint-order="stroke" stroke="#18181b" stroke-width="3.5" stroke-linejoin="round" pointer-events="none">1,5°-Ziel (~${monthlyBudget} kg/M)</text>`
      : '';

    const avgY = avgMonthlyKg != null ? y(avgMonthlyKg) : 0;
    const avgLabelY = avgY < pt + 14 ? avgY + 12 : avgY - 4;
    const avgColor = avgMonthlyKg != null && avgMonthlyKg <= monthlyBudget ? '#38bdf8' : '#f59e0b';
    const avgLine = avgMonthlyKg != null && avgMonthlyKg > 0 && avgMonthlyKg <= max
      ? `<line x1="${pl}" x2="${W - pr}" y1="${avgY.toFixed(1)}" y2="${avgY.toFixed(1)}" stroke="${avgColor}" stroke-opacity="0.75" stroke-dasharray="6 3" pointer-events="none"/>
         <text x="${W - pr - 2}" y="${avgLabelY.toFixed(1)}" text-anchor="end" font-size="10.5" fill="${avgColor}" paint-order="stroke" stroke="#18181b" stroke-width="3.5" stroke-linejoin="round" pointer-events="none">Ø Verbrauch (~${numFmt(avgMonthlyKg, 0)} kg/M)</text>`
      : '';

    const minW = series.length > 14 ? Math.max(580, series.length * 46) : 0;
    const svgCls = minW ? 'w-full h-auto' : 'min-w-[580px] sm:min-w-0 w-full h-auto';
    const svgStyle = minW ? ` style="min-width:${minW}px"` : '';

    return `<div class="overflow-x-auto -mx-1 px-1 pb-1" style="-webkit-overflow-scrolling:touch">
      <svg viewBox="0 0 ${W} ${H}" class="${svgCls}"${svgStyle} role="img" aria-label="Balkendiagramm CO₂e je Monat">${gridV}<line x1="${pl}" x2="${W - pr}" y1="${H - pb}" y2="${H - pb}" stroke="#3f3f46"/>${bars}${budgetLine}${avgLine}</svg>
    </div>
    <p class="sm:hidden text-[11px] text-zinc-500 mt-1 text-center">Wischen für alle Monate · Balken antippen für Details</p>`;
  },

  renderSectorCard(sum) {
    const C = window.FinCarbon;
    return `<div class="space-y-2.5 text-sm">
      ${Object.entries(C.SECTORS).map(([k, label]) => {
        const s = sum.bySector[k];
        const share = sum.grossKg > 0 ? Math.round((s.grossKg / sum.grossKg) * 100) : 0;
        const col = SECTOR_COLORS[k] || SECTOR_COLORS.consumption;
        const active = this.filterSector === k;
        return `
          <button type="button" data-c-pick-sector="${k}" class="w-full text-left rounded-lg p-1.5 -mx-1.5 transition-colors ${active ? 'bg-zinc-800/80 ring-1 ring-emerald-500/40' : 'hover:bg-zinc-800/40'}">
            <div class="flex justify-between items-center text-xs mb-1 gap-2">
              <span class="flex items-center gap-1.5 text-zinc-200">
                <i class="inline-block w-2 h-2 rounded-full ${col.bg}"></i>
                ${esc(label)}
                <span class="text-zinc-500">(${s.count})</span>
              </span>
              <span class="font-mono text-zinc-200">${numFmt(s.grossKg, 1)} kg <span class="text-zinc-500">(${share}%)</span></span>
            </div>
            <div class="w-full bg-zinc-800 h-1.5 rounded-full overflow-hidden">
              <div class="${col.bg} h-full" style="width:${share}%"></div>
            </div>
          </button>`;
      }).join('')}
    </div>`;
  },

  renderSourceCard(sum) {
    const entries = Object.values(sum.bySource).sort((a, b) => b.grossKg - a.grossKg);
    if (!entries.length) return '<p class="text-xs text-zinc-500">Noch keine Buchungen im Zeitraum.</p>';
    return `<div class="divide-y divide-zinc-800/80 text-xs">
      ${entries.map(s => {
        const badge = SOURCE_BADGES[s.source] || { short: s.source, cls: 'bg-zinc-800 text-zinc-300 border-zinc-700' };
        const active = this.filterSource === s.source;
        return `
          <button type="button" data-c-pick-source="${esc(s.source)}" class="w-full text-left py-2 px-1.5 -mx-1.5 rounded flex items-center justify-between gap-2 ${active ? 'bg-zinc-800/80' : 'hover:bg-zinc-800/40'}">
            <div class="flex items-center gap-2 min-w-0">
              <span class="px-1.5 py-0.5 rounded border text-[10px] shrink-0 ${badge.cls}">${esc(badge.short)}</span>
              <span class="text-zinc-200 truncate">${esc(s.label)}</span>
              <span class="text-zinc-500">(${s.count})</span>
            </div>
            <div class="text-right shrink-0 font-mono">
              <span class="text-zinc-100">${numFmt(s.netKg, 1)} kg</span>
              ${s.estimatedCount > 0 ? `<span class="text-amber-400 ml-1.5">${s.estimatedCount} est.</span>` : ''}
            </div>
          </button>`;
      }).join('')}
    </div>`;
  },

  renderCostObjectCard(sum) {
    if (!sum.byCostObject.length) return '<p class="text-xs text-zinc-500">Noch keine CO₂e-Buchungen im Zeitraum.</p>';
    return `<div class="divide-y divide-zinc-800/80 text-xs">
      ${sum.byCostObject.map(r => {
        const active = this.filterCostObject === r.costObjectId;
        const typeTag = r.type === 'INTERNAL_ORDER' ? 'IA' : 'KST';
        return `
          <button type="button" data-c-pick-co="${esc(r.costObjectId || '')}" class="w-full text-left py-2 px-1.5 -mx-1.5 rounded flex items-center justify-between gap-2 ${active ? 'bg-zinc-800/80' : 'hover:bg-zinc-800/40'}">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="px-1 py-0.5 rounded text-[9px] bg-zinc-800 text-zinc-400 border border-zinc-700">${typeTag}</span>
                <span class="font-mono text-white">${esc(r.code)}</span>
                <span class="text-zinc-400 truncate">${esc(r.name)}</span>
              </div>
              <div class="text-[11px] text-zinc-500 mt-0.5">
                ${r.count} Buchung${r.count === 1 ? '' : 'en'}
                ${r.estimatedCount > 0 ? ` · <span class="text-amber-400">${r.estimatedCount} geschätzt</span>` : ''}
              </div>
            </div>
            <div class="text-right shrink-0 font-mono">
              <div class="text-zinc-100">${numFmt(r.netKg, 1)} kg</div>
              ${r.spendEur > 0 ? `<div class="text-[11px] text-zinc-500">${eur(r.spendEur)} · ${numFmt(r.kgPerEur, 2)} kg/€</div>` : ''}
            </div>
          </button>`;
      }).join('')}
    </div>`;
  },

  renderActivityCard(sum) {
    if (!sum.byActivity.length) return '<p class="text-xs text-zinc-500">Noch keine Aktivitäten im Zeitraum.</p>';
    const top = sum.byActivity.slice(0, 8);
    return `<div class="divide-y divide-zinc-800/80 text-xs">
      ${top.map(a => {
        const share = sum.grossKg > 0 ? Math.round((a.grossKg / sum.grossKg) * 100) : 0;
        const col = SECTOR_COLORS[a.sector] || SECTOR_COLORS.consumption;
        const active = this.filterActivity === a.activityType;
        return `
          <button type="button" data-c-pick-act="${esc(a.activityType)}" class="w-full text-left py-1.5 px-1.5 -mx-1.5 rounded flex items-center justify-between gap-2 ${active ? 'bg-zinc-800/80 ring-1 ring-emerald-500/40' : 'hover:bg-zinc-800/40'}">
            <div class="min-w-0 flex items-center gap-2">
              <i class="inline-block w-2 h-2 rounded-full shrink-0 ${col.bg}"></i>
              <div class="min-w-0">
                <div class="text-zinc-200 truncate">${esc(a.label)}</div>
                <div class="text-[11px] text-zinc-500 font-mono">${numFmt(a.quantity, 1)} ${esc(a.unit)} · ${a.count}×</div>
              </div>
            </div>
            <div class="text-right shrink-0 font-mono">
              <span class="text-zinc-100">${numFmt(a.netKg, 1)} kg</span>
              <span class="text-zinc-500 ml-1">(${share}%)</span>
            </div>
          </button>`;
      }).join('')}
    </div>`;
  }

};
