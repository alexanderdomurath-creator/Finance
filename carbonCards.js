// carbonCards.js – Kompakte Chart- & Aufschlüsselungskarten für carbonView.js (SAP Fiori Analytical Page)
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const numFmt = (n, d = 1) => Number(n || 0).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });

const SECTOR_COLORS = {
  mobility: { hex: '#38bdf8', bg: 'bg-sky-400', text: 'text-sky-300', label: 'Mobilität' },
  housing: { hex: '#f59e0b', bg: 'bg-amber-500', text: 'text-amber-300', label: 'Wohnen' },
  nutrition: { hex: '#10b981', bg: 'bg-emerald-500', text: 'text-emerald-300', label: 'Ernährung' },
  consumption: { hex: '#a78bfa', bg: 'bg-violet-400', text: 'text-violet-300', label: 'Konsum' }
};

export const SOURCE_BADGES = {
  amber_inventory: { short: 'Amber', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  finance_import: { short: 'Bank', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' },
  manual_travel: { short: 'Manuell', cls: 'bg-zinc-800 text-zinc-300 border-zinc-700' },
  google_timeline: { short: 'Timeline', cls: 'bg-teal-500/15 text-teal-300 border-teal-500/30' },
  reconciliation: { short: 'Abgleich', cls: 'bg-violet-500/15 text-violet-300 border-violet-500/30' }
};

export const carbonCardMixins = {
  renderChartLegend(sum = null) {
    if (this.chartMode === 'status') {
      return `<div class="co2-legend">
        <span class="co2-legend-item"><i class="co2-legend-swatch" style="background:#10b981"></i>verified</span>
        <span class="co2-legend-item"><i class="co2-legend-swatch" style="background:#f59e0b"></i>estimated</span>
      </div>`;
    }
    const items = Object.entries(SECTOR_COLORS).filter(([k]) => {
      if (!sum?.bySector) return true;
      const s = sum.bySector[k];
      return (s && (s.grossKg > 0 || s.count > 0)) || this.filterSector === k;
    });
    if (!items.length) return '';
    return `<div class="co2-legend">
      ${items.map(([, meta]) => `<span class="co2-legend-item"><i class="co2-legend-swatch" style="background:${meta.hex}"></i>${esc(meta.label)}</span>`).join('')}
    </div>`;
  },

  renderChart(series, range, rel = null) {
    const R = window.FinReport;
    const C = window.FinCarbon;
    const total = series.reduce((a, s) => a + s.grossKg, 0);
    if (!series.length || total === 0) {
      return '<div class="co2-chart" style="justify-content:center;align-items:center;"><p class="text-xs text-zinc-500">Noch keine CO₂e-Buchungen im Zeitraum.</p></div>';
    }

    const avgMonthlyKg = rel && Number.isFinite(Number(rel.avgMonthlyKg)) ? Number(rel.avgMonthlyKg) : null;
    const monthlyBudget = Math.round((C.TARGET_15C_TONS * 1000) / 12);
    const maxRaw = Math.max(10, ...series.map(s => s.grossKg), avgMonthlyKg > 0 ? avgMonthlyKg : 0);
    const max = this.excludeFlights ? Math.max(maxRaw * 1.1, monthlyBudget * 1.15) : maxRaw * 1.04;

    const inRange = m => m >= range.fromMonth && m <= range.toMonth;
    const pct = v => Math.max(0, Math.min(100, (v / max) * 100));

    // Referenzlinien (rechtsbündige kleine Pills, Kollisionsvermeidung)
    const showBudget = monthlyBudget <= max && monthlyBudget > 0;
    const showAvg = avgMonthlyKg != null && avgMonthlyKg > 0 && avgMonthlyKg <= max;
    const budgetBottomPct = showBudget ? pct(monthlyBudget) : null;
    const avgBottomPct = showAvg ? pct(avgMonthlyKg) : null;
    const avgColor = avgMonthlyKg != null && avgMonthlyKg <= monthlyBudget ? '#38bdf8' : '#f59e0b';

    const budgetPos = budgetBottomPct != null && budgetBottomPct > 78 ? 'below' : 'above';
    let avgPos = avgBottomPct != null && avgBottomPct > 78 ? 'below' : 'above';
    let finalBudgetPos = budgetPos;
    if (showBudget && showAvg && Math.abs(budgetBottomPct - avgBottomPct) < 15) {
      if (budgetBottomPct >= avgBottomPct) {
        finalBudgetPos = 'above';
        avgPos = 'below';
      } else {
        avgPos = 'above';
        finalBudgetPos = 'below';
      }
    }

    // Kompakte Y-Skala (nur 100 % wenn Platz nicht von avg/budget-Pill belegt ist)
    const showMaxTick = (!showAvg || avgBottomPct < 82) && (!showBudget || budgetBottomPct < 82);
    const showMidTick = (!showAvg || Math.abs(avgBottomPct - 50) >= 11) && (!showBudget || Math.abs(budgetBottomPct - 50) >= 11);

    const barsHtml = series.map((s) => {
      const dimStyle = inRange(s.month) ? '' : 'opacity:0.35;';
      const segments = this.chartMode === 'status'
        ? [
            { val: Math.max(0, s.verifiedKg), hex: '#10b981', label: 'Verifiziert' },
            { val: Math.max(0, s.estimatedKg), hex: '#f59e0b', label: 'Geschätzt' }
          ]
        : [
            { val: s.bySector.mobility, hex: SECTOR_COLORS.mobility.hex, label: 'Mobilität' },
            { val: s.bySector.housing, hex: SECTOR_COLORS.housing.hex, label: 'Wohnen' },
            { val: s.bySector.nutrition, hex: SECTOR_COLORS.nutrition.hex, label: 'Ernährung' },
            { val: s.bySector.consumption, hex: SECTOR_COLORS.consumption.hex, label: 'Konsum' }
          ];

      const activeSegs = segments.filter(seg => seg.val > 0);
      const totalBarPct = pct(s.grossKg);
      const segsHtml = activeSegs.length
        ? activeSegs.map((seg) => {
            const shareOfBar = s.grossKg > 0 ? (seg.val / s.grossKg) * 100 : 0;
            return `<div style="width:100%;height:${shareOfBar.toFixed(2)}%;background:${seg.hex};min-height:1.5px"></div>`;
          }).join('')
        : '';

      const tipLines = [
        `Brutto: ${numFmt(s.grossKg, 1)} kg`,
        s.offsetKg > 0 ? `Offset: −${numFmt(s.offsetKg, 1)} kg` : null,
        `Netto: ${numFmt(s.netKg, 1)} kg (${s.count} Buch.)`,
        ...activeSegs.map(seg => `${seg.label}: ${numFmt(seg.val, 1)} kg`)
      ].filter(Boolean).join('||');

      return `<div class="co2-bar-col" style="${dimStyle}" data-c-tip-title="${esc(R.monthLabel(s.month))}" data-c-tip-lines="${esc(tipLines)}">
        <div class="co2-bar-col-bg"></div>
        <div class="co2-bar-stack" style="height:${totalBarPct.toFixed(2)}%;min-height:${s.grossKg > 0 ? '2px' : '0'}">
          ${segsHtml}
        </div>
      </div>`;
    }).join('');

    const labelsHtml = series.map((s, i) => {
      const cls = inRange(s.month) ? 'co2-chart-xlabel' : 'co2-chart-xlabel is-dim';
      const showYear = s.month.endsWith('-01') || i === 0;
      const monthText = `${R.monthShort(s.month)}${showYear ? ' ' + s.month.slice(2, 4) : ''}`;
      return `<div class="${cls}">${esc(monthText)}</div>`;
    }).join('');

    const minInnerW = series.length > 14 ? Math.max(520, series.length * 40) : 420;

    return `<div class="co2-chart-wrap">
      <div class="co2-chart" style="height:200px;min-height:200px;min-width:${minInnerW}px" role="img" aria-label="Balkendiagramm CO₂e je Monat">
        <div class="co2-chart-plot">
          <!-- Gitternetz 100% & 50% -->
          <div class="co2-ref-line" style="top:0">
            ${showMaxTick ? `<span class="co2-ref-pill above" style="color:#71717a;font-size:10px">${numFmt(max, 0)} kg</span>` : ''}
          </div>
          <div class="co2-ref-line" style="bottom:50%">
            ${showMidTick ? `<span class="co2-ref-pill above" style="color:#71717a;font-size:10px">${numFmt(max * 0.5, 0)} kg</span>` : ''}
          </div>

          <!-- Balken -->
          <div class="co2-chart-bars">${barsHtml}</div>

          <!-- Referenzlinie 1,5°-Ziel (rechtsbündige Pill) -->
          ${showBudget ? `
            <div class="co2-ref-line is-front" style="bottom:${budgetBottomPct.toFixed(2)}%;border-top-color:rgba(16,185,129,0.7)">
              <span class="co2-ref-pill ${finalBudgetPos}" style="color:#34d399;border:1px solid rgba(16,185,129,0.3)">1,5°-Ziel (~${monthlyBudget} kg/M)</span>
            </div>` : ''}

          <!-- Referenzlinie Ø Verbrauch (rechtsbündige Pill) -->
          ${showAvg ? `
            <div class="co2-ref-line is-front" style="bottom:${avgBottomPct.toFixed(2)}%;border-top-color:${avgColor}">
              <span class="co2-ref-pill ${avgPos}" style="color:${avgColor};border:1px solid rgba(113,113,122,0.45)">Ø Verbrauch (~${numFmt(avgMonthlyKg, 0)} kg/M)</span>
            </div>` : ''}
        </div>

        <!-- Einmalige X-Achsen-Labels -->
        <div class="co2-chart-xaxis">${labelsHtml}</div>
      </div>
    </div>
    <p class="sm:hidden text-[11px] text-zinc-500 mt-1 text-center">Wischen für alle Monate · Balken antippen für Details</p>`;
  },

  renderSectorCard(sum) {
    const C = window.FinCarbon;
    const rows = Object.entries(C.SECTORS).filter(([k]) => {
      const s = sum.bySector[k];
      return (s && (s.grossKg > 0 || s.count > 0)) || this.filterSector === k;
    });
    if (!rows.length) return '<p class="text-xs text-zinc-500">Keine Sektordaten im Zeitraum.</p>';
    return `<div class="space-y-2 text-xs">
      ${rows.map(([k, label]) => {
        const s = sum.bySector[k];
        const share = sum.grossKg > 0 ? Math.round((s.grossKg / sum.grossKg) * 100) : 0;
        const col = SECTOR_COLORS[k] || SECTOR_COLORS.consumption;
        const active = this.filterSector === k;
        return `
          <button type="button" data-c-pick-sector="${k}" class="w-full text-left rounded-lg p-1.5 -mx-1.5 transition-colors ${active ? 'bg-zinc-800/80 ring-1 ring-emerald-500/40' : 'hover:bg-zinc-800/40'}">
            <div class="flex justify-between items-center text-[11px] mb-1 gap-1.5">
              <span class="flex items-center gap-1.5 text-zinc-200 min-w-0 truncate">
                <i class="co2-legend-swatch" style="background:${col.hex};border-radius:9999px"></i>
                <span class="truncate">${esc(label)}</span>
                <span class="text-zinc-500">(${s.count})</span>
              </span>
              <span class="font-mono text-zinc-200 shrink-0">${numFmt(s.grossKg, 1)} kg <span class="text-zinc-500">(${share}%)</span></span>
            </div>
            <div class="w-full bg-zinc-800 h-1.5 rounded-full overflow-hidden">
              <div class="${col.bg} h-full" style="width:${share}%;background:${col.hex}"></div>
            </div>
          </button>`;
      }).join('')}
    </div>`;
  },

  renderSourceCard(sum) {
    const entries = Object.values(sum.bySource).sort((a, b) => b.grossKg - a.grossKg);
    if (!entries.length) return '<p class="text-xs text-zinc-500">Noch keine Buchungen im Zeitraum.</p>';
    return `<div class="divide-y divide-zinc-800/80 text-[11px]">
      ${entries.map(s => {
        const badge = SOURCE_BADGES[s.source] || { short: s.source, cls: 'bg-zinc-800 text-zinc-300 border-zinc-700' };
        const active = this.filterSource === s.source;
        return `
          <button type="button" data-c-pick-source="${esc(s.source)}" class="w-full text-left py-1.5 px-1.5 -mx-1.5 rounded flex items-center justify-between gap-2 ${active ? 'bg-zinc-800/80' : 'hover:bg-zinc-800/40'}">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="px-1.5 py-0.5 rounded border text-[10px] leading-none shrink-0 ${badge.cls}">${esc(badge.short)}</span>
              <span class="text-zinc-200 truncate">${esc(s.label)}</span>
              <span class="text-zinc-500 shrink-0">(${s.count})</span>
            </div>
            <div class="text-right shrink-0 font-mono">
              <span class="text-zinc-100">${numFmt(s.netKg, 1)} kg</span>
              ${s.estimatedCount > 0 ? `<div class="text-[10px] text-amber-400 leading-tight">${s.estimatedCount} est.</div>` : ''}
            </div>
          </button>`;
      }).join('')}
    </div>`;
  },

  renderCostObjectCard(sum) {
    if (!sum.byCostObject.length) return '<p class="text-xs text-zinc-500">Noch keine CO₂e-Buchungen im Zeitraum.</p>';
    return `<div class="divide-y divide-zinc-800/80 text-[11px]">
      ${sum.byCostObject.map(r => {
        const active = this.filterCostObject === r.costObjectId;
        const typeTag = r.type === 'INTERNAL_ORDER' ? 'IA' : 'KST';
        return `
          <button type="button" data-c-pick-co="${esc(r.costObjectId || '')}" class="w-full text-left py-1.5 px-1.5 -mx-1.5 rounded flex items-center justify-between gap-2 ${active ? 'bg-zinc-800/80' : 'hover:bg-zinc-800/40'}">
            <div class="min-w-0">
              <div class="flex items-center gap-1">
                <span class="px-1 py-0.5 rounded text-[9px] leading-none bg-zinc-800 text-zinc-400 border border-zinc-700 shrink-0">${typeTag}</span>
                <span class="font-mono text-white truncate">${esc(r.code)}</span>
              </div>
              <div class="text-[10px] text-zinc-500 truncate mt-0.5">
                ${r.name ? `${esc(r.name)} · ` : ''}${r.count}×${r.estimatedCount > 0 ? ` · <span class="text-amber-400">${r.estimatedCount} est.</span>` : ''}
              </div>
            </div>
            <div class="text-right shrink-0 font-mono">
              <div class="text-zinc-100">${numFmt(r.netKg, 1)} kg</div>
              ${r.spendEur > 0 ? `<div class="text-[10px] text-zinc-500 leading-tight">${eur(r.spendEur)}</div>` : ''}
            </div>
          </button>`;
      }).join('')}
    </div>`;
  },

  renderActivityCard(sum) {
    if (!sum.byActivity.length) return '<p class="text-xs text-zinc-500">Noch keine Aktivitäten im Zeitraum.</p>';
    const top = sum.byActivity.slice(0, 8);
    return `<div class="divide-y divide-zinc-800/80 text-[11px]">
      ${top.map(a => {
        const share = sum.grossKg > 0 ? Math.round((a.grossKg / sum.grossKg) * 100) : 0;
        const col = SECTOR_COLORS[a.sector] || SECTOR_COLORS.consumption;
        const active = this.filterActivity === a.activityType;
        return `
          <button type="button" data-c-pick-act="${esc(a.activityType)}" class="w-full text-left py-1.5 px-1.5 -mx-1.5 rounded flex items-center justify-between gap-2 ${active ? 'bg-zinc-800/80 ring-1 ring-emerald-500/40' : 'hover:bg-zinc-800/40'}">
            <div class="min-w-0 flex items-center gap-1.5">
              <i class="co2-legend-swatch" style="background:${col.hex};border-radius:9999px"></i>
              <div class="min-w-0">
                <div class="text-zinc-200 truncate">${esc(a.label)}</div>
                <div class="text-[10px] text-zinc-500 font-mono">${numFmt(a.quantity, 1)} ${esc(a.unit)} · ${a.count}×</div>
              </div>
            </div>
            <div class="text-right shrink-0 font-mono">
              <span class="text-zinc-100">${numFmt(a.netKg, 1)} kg</span>
              <div class="text-[10px] text-zinc-500 leading-tight">${share}%</div>
            </div>
          </button>`;
      }).join('')}
    </div>`;
  }
};
