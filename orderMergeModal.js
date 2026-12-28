// orderMergeModal.js – Auftragsharmonisierung (Merge von statistischen Innenaufträgen)
// Desktop: breiter 2-spaltiger Side-by-Side-Vergleich.
// Mobile: kompaktes Single-Column Bottom Sheet.

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });

const STATUS_META = {
  PLANNED: { label: 'Geplant', cls: 'bg-zinc-800 text-zinc-300 border-zinc-700' },
  ACTIVE: { label: 'Aktiv', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  CLOSED: { label: 'Abgeschlossen', cls: 'bg-red-950/40 text-red-300 border-red-900/50' }
};

function normalizeStats(raw) {
  if (!raw) return { docCount: 0, posCount: 0, total: 0 };
  const docCount = Number.isFinite(raw.docCount)
    ? raw.docCount
    : (raw.docIds instanceof Set ? raw.docIds.size : Number(raw.count || 0));
  const posCount = Number.isFinite(raw.posCount)
    ? raw.posCount
    : Number(raw.count || 0);
  const total = Math.round(Number(raw.total || 0) * 100) / 100;
  return { docCount, posCount, total };
}

function formatPeriod(o) {
  if (typeof window !== 'undefined' && window.FinReport?.formatOrderPeriod) {
    return window.FinReport.formatOrderPeriod(o);
  }
  if (!o?.period_year) return '';
  return o.period_month ? `${String(o.period_month).padStart(2, '0')}/${o.period_year}` : String(o.period_year);
}

/**
 * Liefert alle wählbaren Ziel-Innenaufträge (nie den Quellauftrag selbst).
 */
export function filterTargetOrders(objects, sourceId) {
  return (objects || [])
    .filter(o => o && o.type === 'INTERNAL_ORDER' && o.id !== sourceId)
    .sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
}

/**
 * Berechnet die Vorschau-Kennzahlen nach dem Zusammenführen.
 */
export function computeMergePreview(sourceStatsRaw, targetStatsRaw) {
  const src = normalizeStats(sourceStatsRaw);
  const tgt = normalizeStats(targetStatsRaw);
  return {
    source: src,
    target: tgt,
    merged: {
      docCount: src.docCount + tgt.docCount,
      posCount: src.posCount + tgt.posCount,
      total: Math.round((src.total + tgt.total) * 100) / 100
    }
  };
}

/**
 * Formatiert die Erfolgs-Toast-Meldung aus dem RPC-Ergebnis.
 */
export function formatMergeResultMessage(res, sourceCode = '', targetCode = '') {
  const entries = Number(res?.moved_entries || 0);
  const entryLabel = entries === 1 ? 'Belegzeile' : 'Belegzeilen';
  const extras = [];
  if (Number(res?.moved_carbon || 0) > 0) extras.push(`${res.moved_carbon} CO₂e`);
  if (Number(res?.moved_invoices || 0) > 0) extras.push(`${res.moved_invoices} Rechnung${res.moved_invoices === 1 ? '' : 'en'}`);
  if (Number(res?.moved_time || 0) > 0) extras.push(`${res.moved_time} Zeit`);
  if (Number(res?.moved_merchants || 0) > 0) extras.push(`${res.moved_merchants} Händler`);
  const extraText = extras.length ? ` (inkl. ${extras.join(', ')})` : '';
  const fromTo = (sourceCode && targetCode) ? ` ${sourceCode} → ${targetCode}:` : '';
  return `${fromTo} ${entries} ${entryLabel} umgebucht${extraText}, Quellauftrag gelöscht.`.trim();
}

function formatDocCount(n) {
  return `${n} ${n === 1 ? 'Beleg' : 'Belege'}`;
}

function formatPosCount(n) {
  return `${n} ${n === 1 ? 'Position' : 'Positionen'}`;
}

/**
 * Öffnet das responsive Merge-Modal (Desktop: Side-by-Side, Mobile: Bottom Sheet).
 */
export function openOrderMergeModal({ supabase, sourceOrder, objects, usageStats, onNotify = null, onSuccess = null }) {
  if (!sourceOrder || sourceOrder.type !== 'INTERNAL_ORDER') return;
  const notify = onNotify || (() => {});
  const targets = filterTargetOrders(objects, sourceOrder.id);
  if (!targets.length) {
    notify('Kein weiterer Innenauftrag zum Zusammenführen vorhanden.');
    return;
  }

  // Eventuell offenes Vorgänger-Modal entfernen
  document.getElementById('co-merge-modal')?.remove();

  const byId = new Map((objects || []).map(o => [o.id, o]));
  const parentOf = o => (o?.parent_cost_object_id ? byId.get(o.parent_cost_object_id) : null);
  const srcStats = normalizeStats(usageStats?.get(sourceOrder.id));
  const srcStatus = STATUS_META[sourceOrder.status] || STATUS_META.ACTIVE;
  const srcParent = parentOf(sourceOrder);
  const srcPeriod = formatPeriod(sourceOrder);

  const optionHtml = [
    '<option value="">Zielauftrag wählen…</option>',
    ...targets.map(t => {
      const p = formatPeriod(t);
      const st = normalizeStats(usageStats?.get(t.id));
      const closedHint = t.status === 'CLOSED' ? ' · Abgeschlossen' : '';
      const periodHint = p ? ` · ${p}` : '';
      const statsHint = st.posCount > 0 ? ` (${formatDocCount(st.docCount)}, ${eur(st.total)})` : ' (0 Belege)';
      return `<option value="${esc(t.id)}">${esc(t.code)} – ${esc(t.name)}${esc(periodHint)}${esc(closedHint)}${esc(statsHint)}</option>`;
    })
  ].join('');

  const modal = document.createElement('div');
  modal.id = 'co-merge-modal';
  modal.className = 'fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'co-merge-title');

  modal.innerHTML = `
    <div class="bg-zinc-900 border-t sm:border border-zinc-800 rounded-t-2xl sm:rounded-xl w-full sm:max-w-3xl max-h-[92vh] sm:max-h-[90vh] overflow-y-auto text-zinc-100 shadow-2xl">
      <!-- Mobile Bottom-Sheet Drag Indicator -->
      <div class="sm:hidden flex justify-center pt-2.5 pb-1">
        <div class="w-10 h-1 rounded-full bg-zinc-700"></div>
      </div>

      <!-- Header -->
      <div class="flex items-start justify-between gap-3 px-4 sm:px-5 pt-2 sm:pt-4 pb-3 border-b border-zinc-800/80">
        <div>
          <h2 id="co-merge-title" class="text-base font-semibold text-white">Auftragsharmonisierung</h2>
          <p class="text-xs text-zinc-400 mt-0.5">Alle Belege und verknüpften Ledger-Einträge werden atomar umgebucht. Bilanz, GuV, Sachkonten und Kostenstellen bleiben unverändert.</p>
        </div>
        <button type="button" id="co-merge-close" class="text-zinc-400 hover:text-white text-lg leading-none px-1.5 py-0.5 rounded hover:bg-zinc-800 transition shrink-0" aria-label="Schließen">✕</button>
      </div>

      <!-- Body -->
      <div class="p-4 sm:p-5 space-y-4 sm:space-y-0 sm:grid sm:grid-cols-2 sm:gap-4">
        <!-- Links (Desktop) / Oben (Mobile): Quellauftrag -->
        <section class="rounded-xl border border-red-900/50 bg-red-950/15 p-3.5 sm:p-4 flex flex-col justify-between gap-3">
          <div>
            <div class="flex items-center justify-between gap-2 mb-2">
              <span class="text-[11px] font-semibold uppercase tracking-wide text-red-300">Quellauftrag</span>
              <span class="inline-flex px-2 py-0.5 rounded text-[10px] uppercase border ${srcStatus.cls}">${srcStatus.label}</span>
            </div>
            <div class="flex items-center gap-2 flex-wrap">
              <span class="font-mono text-sm font-semibold text-white">${esc(sourceOrder.code)}</span>
              ${srcPeriod ? `<span class="inline-flex px-2 py-0.5 rounded text-[10px] font-mono border border-sky-500/30 bg-sky-500/10 text-sky-300">${esc(srcPeriod)}</span>` : ''}
            </div>
            <div class="text-sm text-zinc-200 mt-0.5">${esc(sourceOrder.name)}</div>
            ${srcParent ? `<div class="text-xs text-zinc-400 mt-1">Kostenstelle: <span class="font-mono text-zinc-300">${esc(srcParent.code)}</span> · ${esc(srcParent.name)}</div>` : ''}

            <div class="grid grid-cols-2 gap-2 mt-3">
              <div class="rounded-lg bg-zinc-950/70 border border-zinc-800 p-2.5">
                <div class="text-[10px] uppercase tracking-wide text-zinc-500">Belege / Pos.</div>
                <div class="text-sm font-semibold font-mono text-white mt-0.5">${srcStats.docCount} <span class="text-xs font-normal text-zinc-400">/ ${srcStats.posCount}</span></div>
              </div>
              <div class="rounded-lg bg-zinc-950/70 border border-zinc-800 p-2.5">
                <div class="text-[10px] uppercase tracking-wide text-zinc-500">Gesamtsumme</div>
                <div class="text-sm font-semibold font-mono text-white mt-0.5">${esc(eur(srcStats.total))}</div>
              </div>
            </div>
          </div>

          <div class="rounded-lg border border-red-800/50 bg-red-950/40 px-3 py-2 text-xs text-red-200 flex items-start gap-2">
            <span class="shrink-0 mt-0.5" aria-hidden="true">⚠</span>
            <span>Wird nach dem Umbuchen unwiderruflich gelöscht.</span>
          </div>
        </section>

        <!-- Rechts (Desktop) / Unten (Mobile): Zielauftrag -->
        <section class="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3.5 sm:p-4 flex flex-col justify-between gap-3">
          <div>
            <div class="flex items-center justify-between gap-2 mb-2">
              <span class="text-[11px] font-semibold uppercase tracking-wide text-emerald-300">Zielauftrag</span>
              <span class="text-[10px] text-zinc-400">Bleibt erhalten</span>
            </div>
            <label class="block text-xs text-zinc-400">
              Auftrag auswählen
              <select id="co-merge-target" class="mt-1 bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white w-full focus:outline-none focus:border-emerald-500">
                ${optionHtml}
              </select>
            </label>

            <!-- Desktop: Detailvergleich & Vorschau -->
            <div id="co-merge-target-details" class="hidden sm:block mt-3 text-xs text-zinc-400">
              Bitte wähle rechts einen Zielauftrag aus, um die Vorschau nach dem Zusammenführen zu sehen.
            </div>

            <!-- Mobile: Kompakte Vorschau-Box -->
            <div id="co-merge-mobile-preview" class="sm:hidden hidden mt-3 rounded-lg border border-emerald-500/30 bg-zinc-950/70 p-3 text-xs text-zinc-200 leading-relaxed"></div>
          </div>

          <div id="co-merge-cc-note" class="hidden rounded-lg border border-amber-500/30 bg-amber-950/30 px-3 py-2 text-xs text-amber-200"></div>
        </section>
      </div>

      <!-- Error Banner -->
      <div id="co-merge-error" class="hidden mx-4 sm:mx-5 mb-2 rounded-lg border border-red-500/50 bg-red-950/60 px-3 py-2 text-xs text-red-200"></div>

      <!-- Footer -->
      <div class="px-4 sm:px-5 pt-3 pb-6 sm:pb-4 border-t border-zinc-800/80 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
        <button type="button" id="co-merge-cancel" class="px-3.5 py-2.5 sm:py-2 text-sm rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 transition">Abbrechen</button>
        <button type="button" id="co-merge-confirm" disabled class="px-4 py-2.5 sm:py-2 text-sm font-semibold rounded-xl bg-red-600 hover:bg-red-500 text-white transition disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2">
          <span id="co-merge-confirm-label">Umbuchen &amp; Quellauftrag löschen</span>
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  let busy = false;
  const targetSel = modal.querySelector('#co-merge-target');
  const detailsEl = modal.querySelector('#co-merge-target-details');
  const mobilePreviewEl = modal.querySelector('#co-merge-mobile-preview');
  const ccNoteEl = modal.querySelector('#co-merge-cc-note');
  const errorEl = modal.querySelector('#co-merge-error');
  const confirmBtn = modal.querySelector('#co-merge-confirm');
  const confirmLabel = modal.querySelector('#co-merge-confirm-label');
  const cancelBtn = modal.querySelector('#co-merge-cancel');
  const closeBtn = modal.querySelector('#co-merge-close');

  const cleanup = () => {
    document.removeEventListener('keydown', onKeyDown);
    modal.remove();
  };

  const closeModal = () => {
    if (busy) return;
    cleanup();
  };

  const onKeyDown = ev => {
    if (ev.key === 'Escape' && !busy) {
      ev.preventDefault();
      cleanup();
    }
  };
  document.addEventListener('keydown', onKeyDown);

  const showError = msg => {
    if (!errorEl) return;
    if (!msg) {
      errorEl.classList.add('hidden');
      errorEl.textContent = '';
    } else {
      errorEl.textContent = msg;
      errorEl.classList.remove('hidden');
    }
  };

  const updatePreview = () => {
    showError('');
    const targetId = targetSel.value;
    const targetOrder = targetId ? byId.get(targetId) : null;
    const valid = Boolean(targetOrder && targetOrder.id !== sourceOrder.id);
    confirmBtn.disabled = !valid || busy;

    if (!valid) {
      detailsEl.innerHTML = 'Bitte wähle einen Zielauftrag aus, um die Vorschau nach dem Zusammenführen zu sehen.';
      mobilePreviewEl.classList.add('hidden');
      mobilePreviewEl.innerHTML = '';
      ccNoteEl.classList.add('hidden');
      ccNoteEl.textContent = '';
      return;
    }

    const preview = computeMergePreview(srcStats, usageStats?.get(targetOrder.id));
    const tgtParent = parentOf(targetOrder);
    const tgtStatus = STATUS_META[targetOrder.status] || STATUS_META.ACTIVE;

    detailsEl.innerHTML = `
      <div class="space-y-2.5">
        <div class="flex items-center justify-between gap-2 text-xs">
          <span class="text-zinc-400">Aktuell (${esc(targetOrder.code)})</span>
          <span class="inline-flex px-2 py-0.5 rounded text-[10px] uppercase border ${tgtStatus.cls}">${tgtStatus.label}</span>
        </div>
        <div class="grid grid-cols-2 gap-2">
          <div class="rounded-lg bg-zinc-950/70 border border-zinc-800 p-2.5">
            <div class="text-[10px] uppercase tracking-wide text-zinc-500">Belege / Pos.</div>
            <div class="text-sm font-semibold font-mono text-zinc-200 mt-0.5">${preview.target.docCount} <span class="text-xs font-normal text-zinc-400">/ ${preview.target.posCount}</span></div>
          </div>
          <div class="rounded-lg bg-zinc-950/70 border border-zinc-800 p-2.5">
            <div class="text-[10px] uppercase tracking-wide text-zinc-500">Gesamtsumme</div>
            <div class="text-sm font-semibold font-mono text-zinc-200 mt-0.5">${esc(eur(preview.target.total))}</div>
          </div>
        </div>

        <div class="rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-2.5">
          <div class="text-[10px] uppercase tracking-wide text-emerald-300 font-semibold mb-1">Nach dem Zusammenführen</div>
          <div class="flex items-baseline justify-between gap-2">
            <span class="font-mono text-sm font-semibold text-white">${formatDocCount(preview.merged.docCount)} <span class="text-xs font-normal text-emerald-200/80">(${formatPosCount(preview.merged.posCount)})</span></span>
            <span class="font-mono text-sm font-semibold text-emerald-300">${esc(eur(preview.merged.total))}</span>
          </div>
        </div>
      </div>
    `;

    mobilePreviewEl.classList.remove('hidden');
    mobilePreviewEl.innerHTML = `<strong class="text-white">${formatDocCount(preview.source.docCount)}</strong> über <strong class="text-white font-mono">${esc(eur(preview.source.total))}</strong> werden auf <span class="font-mono text-emerald-300">${esc(targetOrder.code)}</span> umgebucht. Der Quellauftrag wird anschließend gelöscht.`;

    if (sourceOrder.parent_cost_object_id && targetOrder.parent_cost_object_id && sourceOrder.parent_cost_object_id !== targetOrder.parent_cost_object_id) {
      ccNoteEl.classList.remove('hidden');
      ccNoteEl.textContent = `Hinweis: Der Zielauftrag hängt an Kostenstelle ${tgtParent?.code || '—'} (abweichend von ${srcParent?.code || '—'}). Im Kostenstellen-Drilldown wechseln die umgebuchten Belege zu ${tgtParent?.code || 'der Ziel-Kostenstelle'}.`;
    } else {
      ccNoteEl.classList.add('hidden');
      ccNoteEl.textContent = '';
    }
  };

  targetSel.addEventListener('change', updatePreview);
  closeBtn.addEventListener('click', closeModal);
  cancelBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', ev => { if (ev.target === modal) closeModal(); });

  confirmBtn.addEventListener('click', async () => {
    const targetId = targetSel.value;
    const targetOrder = targetId ? byId.get(targetId) : null;
    if (!targetOrder || targetOrder.id === sourceOrder.id || busy) return;

    busy = true;
    showError('');
    targetSel.disabled = true;
    confirmBtn.disabled = true;
    cancelBtn.disabled = true;
    closeBtn.disabled = true;
    confirmLabel.textContent = 'Wird umgebucht…';

    try {
      const { data, error } = await supabase.rpc('merge_internal_orders', {
        p_source_order_id: sourceOrder.id,
        p_target_order_id: targetOrder.id
      });
      if (error) throw error;

      const msg = formatMergeResultMessage(data, sourceOrder.code, targetOrder.code);
      cleanup();
      notify(msg);
      if (typeof onSuccess === 'function') await onSuccess(data);
    } catch (err) {
      busy = false;
      targetSel.disabled = false;
      cancelBtn.disabled = false;
      closeBtn.disabled = false;
      confirmBtn.disabled = false;
      confirmLabel.textContent = 'Umbuchen & Quellauftrag löschen';
      const errText = err?.message || String(err);
      const hint = /merge_internal_orders|does not exist|schema cache/i.test(errText)
        ? ' (Bitte Migration supabase/migrations/20261228_merge_internal_orders.sql in Supabase ausführen.)'
        : '';
      const fullMsg = `Zusammenführen fehlgeschlagen: ${errText}${hint}`;
      showError(fullMsg);
      notify(fullMsg);
    }
  });

  // Focus target select for fast keyboard workflow on desktop
  if (typeof window !== 'undefined' && window.innerWidth >= 640) {
    targetSel.focus();
  }
}
