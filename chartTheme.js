// chartTheme.js – Zentrales Anthrazit-Blau / Neon-Glow Chart-Design-System für Dashboard & Detailansichten.

export const CHART_COLORS = {
  teal: '#2DD4BF',
  tealLight: '#5EEAD4',
  tealDark: '#0F766E',
  sky: '#38BDF8',
  skyLight: '#E0F2FE',
  indigo: '#818CF8',
  violet: '#A78BFA',
  slateTop: '#334155',
  slateBot: '#1E293B',
  border: '#1E2633',
  grid: '#64748B',
  textLight: '#F1F5F9',
  textMuted: '#94A3B8',
  textDim: '#64748B',
  negative: '#F87171',
  warning: '#F59E0B'
};

export const CAT_COLORS = ['#2DD4BF', '#38BDF8', '#818CF8', '#A78BFA'];

export const CO2_SECTORS = [
  { id: 'mobility',    label: 'Mobilität',        color: '#2DD4BF', colorEnd: '#06B6D4' },
  { id: 'nutrition',   label: 'Ernährung',        color: '#38BDF8', colorEnd: '#3B82F6' },
  { id: 'housing',     label: 'Wohnen & Energie', color: '#818CF8', colorEnd: '#6366F1' },
  { id: 'consumption', label: 'Konsum',           color: '#A78BFA', colorEnd: '#8B5CF6' }
];

/**
 * Erzeugt die gemeinsamen SVG-<defs> für Verlaufs-Balken-/Linien-Diagramme
 * (Mint-Teal-Balken, Slate-Balken, Sky-Blue-Area-Fill, feGaussianBlur-Glow-Filter).
 */
export function buildFlowChartDefs(uid) {
  return `<defs>
    <linearGradient id="${uid}-inc" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#5EEAD4" stop-opacity="1"/>
      <stop offset="28%" stop-color="#2DD4BF" stop-opacity="0.96"/>
      <stop offset="100%" stop-color="#0F766E" stop-opacity="0.25"/>
    </linearGradient>
    <linearGradient id="${uid}-exp" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#64748B" stop-opacity="0.88"/>
      <stop offset="100%" stop-color="#334155" stop-opacity="0.45"/>
    </linearGradient>
    <linearGradient id="${uid}-area" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="rgba(56,189,248,0.18)"/>
      <stop offset="100%" stop-color="rgba(56,189,248,0)"/>
    </linearGradient>
    <filter id="${uid}-glow" x="-35%" y="-35%" width="170%" height="170%">
      <feGaussianBlur stdDeviation="3.5" result="blur"/>
      <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>`;
}

/**
 * Erzeugt die SVG-<defs> für Donut-Diagramme (Sektor-Gradients + Neon-Blur-Filter).
 */
export function buildDonutDefs(uid, sectors = CO2_SECTORS) {
  const grads = (sectors || []).map(s =>
    `<linearGradient id="${uid}-${s.id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${s.color}"/><stop offset="100%" stop-color="${s.colorEnd || s.color}"/></linearGradient>`
  ).join('');
  return `<defs>${grads}
    <radialGradient id="${uid}-center-glow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="rgba(45,212,191,0.10)"/>
      <stop offset="65%" stop-color="rgba(45,212,191,0.03)"/>
      <stop offset="100%" stop-color="rgba(45,212,191,0)"/>
    </radialGradient>
    <filter id="${uid}-neon" x="-80%" y="-80%" width="260%" height="260%">
      <feGaussianBlur in="SourceGraphic" stdDeviation="12" result="blurOuter"/>
      <feGaussianBlur in="SourceGraphic" stdDeviation="4" result="blurInner"/>
      <feMerge>
        <feMergeNode in="blurOuter"/>
        <feMergeNode in="blurInner"/>
      </feMerge>
    </filter>
  </defs>`;
}

/**
 * Erzeugt einen leuchtenden Datenpunkt für Saldo-Linien (heller Kern + blauer/roter Halo).
 */
export function renderSaldoPoint({ cx, cy, isActive = false, isNeg = false, pointerEventsNone = false }) {
  const col = isNeg ? CHART_COLORS.negative : CHART_COLORS.sky;
  const pe = pointerEventsNone ? ' pointer-events="none"' : '';
  return `<g${pe}>
    <circle cx="${Number(cx).toFixed(1)}" cy="${Number(cy).toFixed(1)}" r="${isActive ? '7.5' : '5.5'}" fill="${col}" opacity="${isActive ? '0.38' : '0.28'}" style="filter:blur(2px)"/>
    <circle cx="${Number(cx).toFixed(1)}" cy="${Number(cy).toFixed(1)}" r="${isActive ? '3.5' : '2.8'}" fill="${CHART_COLORS.skyLight}" stroke="${col}" stroke-width="1.8"/>
  </g>`;
}

/** Subtiler Neon-Glow für HTML-Balken (Progress-Bars / Kostenarten). */
export function barGlowStyle(color) {
  const c = String(color || '').toUpperCase();
  if (c === '#2DD4BF') return 'box-shadow:0 0 8px rgba(45,212,191,0.25);';
  if (c === '#38BDF8') return 'box-shadow:0 0 8px rgba(56,189,248,0.22);';
  return '';
}

/** Dezenter SVG drop-shadow Glow für Einnahmen-Balken. */
export const INCOME_BAR_GLOW = 'filter:drop-shadow(0 0 8px rgba(45,212,191,0.35))';
