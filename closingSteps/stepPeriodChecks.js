// closingSteps/stepPeriodChecks.js – Schritt 4: Perioden-Checks (CO2 & Vollständigkeit)

export const stepPeriodChecks = {
  id: 'period_checks',
  title: 'Perioden-Checks',
  subtitle: 'CO₂-Ledger & Vollständigkeit prüfen',

  evaluate(ctx) {
    const co2 = ctx.preview.co2_checks || {};
    const reviewed = !!ctx.checklist.period_checks?.co2_reviewed;
    if ((co2.entry_count || 0) === 0 && !reviewed) {
      return { status: 'warn', badge: '0 CO₂-Sätze' };
    }
    return reviewed
      ? { status: 'ok', badge: `${Number(co2.total_kg || 0).toFixed(1)} kg` }
      : { status: 'warn', badge: 'Prüfen' };
  },

  render(container, ctx) {
    const { esc } = ctx;
    const co2 = ctx.preview.co2_checks || {};
    const kpis = ctx.preview.kpis || {};
    const reviewed = !!ctx.checklist.period_checks?.co2_reviewed;

    container.innerHTML = `
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-base font-semibold text-white">4. Perioden-Checks (CO₂ &amp; Vollständigkeit)</h3>
            <p class="text-xs text-zinc-400">Plausibilitätsprüfung der CO₂-Buchungen (<code class="text-zinc-300">carbon_ledger</code>) und offenen Prüfpunkte für ${esc(ctx.period)}.</p>
          </div>
          <label class="flex items-center gap-2 text-xs text-zinc-300 bg-zinc-950 border border-zinc-800 px-3 py-1.5 rounded-lg cursor-pointer">
            <input type="checkbox" id="chk-co2-reviewed" ${reviewed ? 'checked' : ''} class="rounded bg-zinc-800 border-zinc-700 text-emerald-500">
            <span>Perioden-Checks bestätigt</span>
          </label>
        </div>

        <div class="grid sm:grid-cols-3 gap-3">
          <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
            <div class="text-xs text-zinc-400">CO₂-Emissionen (${esc(ctx.period)})</div>
            <div class="text-lg font-mono font-semibold text-white mt-1">${Number(co2.total_kg || 0).toFixed(2)} kg CO₂e</div>
            <div class="text-xs text-zinc-500 mt-0.5">${co2.entry_count || 0} Buchungen im Ledger</div>
          </div>
          <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
            <div class="text-xs text-zinc-400">Gutschriften / Offsets</div>
            <div class="text-lg font-mono font-semibold text-emerald-400 mt-1">${Number(co2.offset_kg || 0).toFixed(2)} kg CO₂e</div>
          </div>
          <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
            <div class="text-xs text-zinc-400">Offene Blocker (4990 / 1900)</div>
            <div class="text-lg font-mono font-semibold ${(kpis.open_4990_count || 0) > 0 ? 'text-amber-400' : 'text-emerald-400'} mt-1">
              ${kpis.open_4990_count || 0} / ${kpis.open_ember_count || 0}
            </div>
          </div>
        </div>

        ${(co2.entry_count || 0) === 0 ? `
          <div class="bg-amber-950/30 border border-amber-700/40 rounded-lg p-3 text-xs text-amber-300">
            Hinweis: Für ${esc(ctx.period)} liegen noch keine Einträge in <code class="font-mono">carbon_ledger</code> vor. Falls Energie-/Mobilitäts- oder Amber-Verbräuche angefallen sind, bitte prüfen oder oben bewusst abhaken.
          </div>
        ` : ''}
      </div>
    `;

    container.querySelector('#chk-co2-reviewed')?.addEventListener('change', (e) => {
      ctx.updateChecklist('period_checks', { co2_reviewed: e.target.checked });
    });
  }
};
