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
    <filter id="${uid}-neon" x="-70%" y="-70%" width="240%" height="240%">
      <feGaussianBlur in="SourceGraphic" stdDeviation="8" result="blurOuter"/>
      <feGaussianBlur in="SourceGraphic" stdDeviation="3" result="blurInner"/>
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

const _escTip = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * Serialisiert ein Tooltip-Objekt sicher als data-stash-tip-Attribut.
 * Format: { title, badge?, rows: [{ label, value, color?, tone? ('pos'|'neg'|'warn') }], note? }
 */
export function tipAttr(payload) {
  if (!payload) return '';
  try {
    return `data-stash-tip="${_escTip(JSON.stringify(payload))}"`;
  } catch {
    return '';
  }
}

let _tooltipsBound = false;

/**
 * Initialisiert einmalig das globale, leichtgewichtige Custom-Tooltip-System
 * (Desktop Mouse-Hover via pointerType === 'mouse', Touch-safe, Viewport-Kollisionsschutz).
 */
export function initStashTooltips() {
  if (_tooltipsBound || typeof document === 'undefined') return;
  _tooltipsBound = true;

  let tipEl = document.getElementById('stash-chart-tooltip');
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.id = 'stash-chart-tooltip';
    tipEl.className = 'stash-chart-tooltip';
    tipEl.setAttribute('role', 'tooltip');
    tipEl.setAttribute('aria-hidden', 'true');
    tipEl.hidden = true;
    document.body.appendChild(tipEl);
  }

  let activeTarget = null;
  let activeDonutWrap = null;

  const setDonutDim = (segEl) => {
    const wrap = segEl?.closest('[data-co2-donut]');
    if (activeDonutWrap && activeDonutWrap !== wrap) {
      activeDonutWrap.querySelectorAll('[data-co2-seg]').forEach(el => { el.style.opacity = ''; });
      activeDonutWrap = null;
    }
    if (!wrap) return;
    activeDonutWrap = wrap;
    const key = segEl.getAttribute('data-co2-seg');
    wrap.querySelectorAll('[data-co2-seg]').forEach(el => {
      el.style.opacity = el.getAttribute('data-co2-seg') === key ? '1' : '0.42';
    });
  };

  const clearDonutDim = () => {
    if (!activeDonutWrap) return;
    activeDonutWrap.querySelectorAll('[data-co2-seg]').forEach(el => { el.style.opacity = ''; });
    activeDonutWrap = null;
  };

  const hide = () => {
    tipEl.hidden = true;
    tipEl.setAttribute('aria-hidden', 'true');
    activeTarget = null;
    clearDonutDim();
  };

  const place = (clientX, clientY) => {
    const pad = 12;
    const offset = 14;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
    const vh = window.innerHeight || document.documentElement.clientHeight || 768;
    const tw = tipEl.offsetWidth || 190;
    const th = tipEl.offsetHeight || 80;
    let left = clientX + offset;
    if (left + tw + pad > vw) left = clientX - tw - offset;
    if (left < pad) left = pad;
    let top = clientY + offset;
    if (top + th + pad > vh) top = clientY - th - offset;
    if (top < pad) top = pad;
    tipEl.style.left = `${left}px`;
    tipEl.style.top = `${top}px`;
  };

  const renderTip = (raw) => {
    let data = null;
    try { data = JSON.parse(raw); } catch { return false; }
    if (!data || (!data.title && !(data.rows && data.rows.length))) return false;
    const badgeHtml = data.badge ? `<span class="stash-tip-badge">${_escTip(data.badge)}</span>` : '';
    const titleHtml = data.title
      ? `<div class="stash-tip-head"><span class="stash-tip-title">${_escTip(data.title)}</span>${badgeHtml}</div>`
      : '';
    const rowsHtml = (data.rows || []).map(r => {
      const dot = r.color ? `<i class="stash-tip-dot" style="background-color:${_escTip(r.color)}"></i>` : '';
      const toneCls = r.tone === 'pos' ? ' is-pos' : r.tone === 'neg' ? ' is-neg' : r.tone === 'warn' ? ' is-warn' : '';
      return `<div class="stash-tip-row"><span class="stash-tip-label">${dot}<span>${_escTip(r.label)}</span></span><span class="stash-tip-val${toneCls}">${_escTip(r.value)}</span></div>`;
    }).join('');
    const noteHtml = data.note ? `<div class="stash-tip-note">${_escTip(data.note)}</div>` : '';
    tipEl.innerHTML = `${titleHtml}${rowsHtml ? `<div class="stash-tip-rows">${rowsHtml}</div>` : ''}${noteHtml}`;
    return true;
  };

  document.addEventListener('pointerover', e => {
    if (e.pointerType !== 'mouse') return;
    const target = e.target?.closest?.('[data-stash-tip]');
    if (!target) {
      if (activeTarget) hide();
      return;
    }
    if (target !== activeTarget) {
      const ok = renderTip(target.getAttribute('data-stash-tip'));
      if (!ok) { hide(); return; }
      activeTarget = target;
      tipEl.hidden = false;
      tipEl.setAttribute('aria-hidden', 'false');
      if (target.hasAttribute('data-co2-seg')) setDonutDim(target);
      else clearDonutDim();
    }
    place(e.clientX, e.clientY);
  }, true);

  document.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse' || tipEl.hidden || !activeTarget) return;
    place(e.clientX, e.clientY);
  }, { passive: true, capture: true });

  document.addEventListener('pointerout', e => {
    if (e.pointerType !== 'mouse' || !activeTarget) return;
    const next = e.relatedTarget?.closest?.('[data-stash-tip]');
    if (!next) hide();
  }, true);

  document.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'mouse') hide();
  }, { passive: true });
  window.addEventListener('scroll', hide, { passive: true, capture: true });
  window.addEventListener('blur', hide);
}
