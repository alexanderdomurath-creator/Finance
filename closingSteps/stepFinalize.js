// closingSteps/stepFinalize.js – Schritt 5: Abschluss & Snapshot (period_closings)

export const stepFinalize = {
  id: 'finalize',
  title: 'Abschluss',
  subtitle: 'Kennzahlen-Snapshot speichern & Periode abschließen',

  evaluate(ctx) {
    const closing = ctx.preview.closing;
    if (closing?.status === 'closed') {
      return { status: 'ok', badge: 'Abgeschlossen' };
    }
    return { status: 'warn', badge: 'Offen' };
  },

  render(container, ctx) {
    const { esc, eur } = ctx;
    const k = ctx.preview.kpis || {};
    const closing = ctx.preview.closing;
    const isClosed = closing?.status === 'closed';
    const has4990 = (k.open_4990_count || 0) > 0;

    container.innerHTML = `
      <div class="space-y-4">
        <div>
          <h3 class="text-base font-semibold text-white">5. Abschluss &amp; Kennzahlen-Snapshot (${esc(ctx.period)})</h3>
          <p class="text-xs text-zinc-400">Idempotenter Monatsabschluss in <code class="text-zinc-300">period_closings</code>. Bereits abgeschlossene Monate können bei Bedarf aktualisiert oder wieder geöffnet werden.</p>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-5 gap-3">
          ${kpiCard('Einnahmen', eur(k.income || 0), 'text-emerald-400')}
          ${kpiCard('Ausgaben', eur(k.expenses || 0), 'text-zinc-100')}
          ${kpiCard('Sparquote', `${Number(k.savings_rate_pct || 0).toFixed(1)} %`, (k.savings || 0) >= 0 ? 'text-emerald-400' : 'text-amber-400')}
          ${kpiCard('Vorräte (1400)', eur(k.inventory_1400_value || 0), 'text-zinc-100')}
          ${kpiCard('CO₂-Summe', `${Number(k.co2_total_kg || 0).toFixed(1)} kg`, 'text-zinc-100')}
        </div>

        ${has4990 ? `
          <div class="bg-amber-950/30 border border-amber-700/40 rounded-lg p-3 text-xs text-amber-300">
            Hinweis: Auf Konto <code class="font-mono">4990</code> sind noch ${k.open_4990_count} Position(en) offen. Du kannst trotzdem abschließen, empfohlen ist aber vorher Schritt 2 zu nullen.
          </div>
        ` : ''}

        <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3 space-y-3">
          <textarea id="closing-notes" rows="2" placeholder="Abschlussnotiz (optional)…" class="w-full bg-zinc-900 border border-zinc-800 rounded px-3 py-2 text-xs text-zinc-200">${esc(closing?.notes || '')}</textarea>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <label class="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input type="checkbox" id="chk-period-lock" ${closing?.is_locked ?? true ? 'checked' : ''} class="rounded bg-zinc-800 border-zinc-700 text-emerald-500">
              <span>Periode mit Warnhinweis sperren (<code class="text-zinc-400">is_locked</code>)</span>
            </label>
            <div class="flex gap-2">
              ${isClosed ? `
                <button type="button" id="btn-reopen-period" class="px-3 py-2 text-xs rounded-lg border border-zinc-700 hover:bg-zinc-800 text-zinc-300">
                  Wieder öffnen
                </button>
              ` : ''}
              <button type="button" id="btn-close-period" class="px-4 py-2 text-sm font-medium rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white">
                ${isClosed ? 'Snapshot aktualisieren' : 'Monat abschließen'}
              </button>
            </div>
          </div>
        </div>

        ${renderHistory(ctx.history || [], esc, eur)}
      </div>
    `;

    container.querySelector('#btn-close-period')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const lock = container.querySelector('#chk-period-lock').checked;
        const notes = container.querySelector('#closing-notes').value.trim() || null;
        const { error } = await ctx.sb.rpc('fin_close_period', {
          p_period: ctx.period,
          p_checklist: ctx.checklist,
          p_lock: lock,
          p_notes: notes
        });
        if (error) throw error;
        ctx.toast(`Monat ${ctx.period} erfolgreich abgeschlossen`);
        await ctx.refresh();
      } catch (err) {
        ctx.toast('Abschluss fehlgeschlagen: ' + (err.message || err));
        btn.disabled = false;
      }
    });

    container.querySelector('#btn-reopen-period')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const { error } = await ctx.sb.rpc('fin_reopen_period', { p_period: ctx.period });
        if (error) throw error;
        ctx.toast(`Periode ${ctx.period} wieder geöffnet`);
        await ctx.refresh();
      } catch (err) {
        ctx.toast('Fehler: ' + (err.message || err));
        btn.disabled = false;
      }
    });
  }
};

function kpiCard(label, value, colorClass) {
  return `
    <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
      <div class="text-[11px] text-zinc-400">${label}</div>
      <div class="text-base font-mono font-semibold mt-1 ${colorClass}">${value}</div>
    </div>
  `;
}

function renderHistory(history, esc, eur) {
  if (!history.length) return '';
  return `
    <div class="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3">
      <div class="text-xs font-medium text-zinc-400 mb-2">Bisherige Monatsabschlüsse</div>
      <div class="overflow-x-auto">
        <table class="w-full text-xs">
          <tr class="text-zinc-500 text-left border-b border-zinc-800">
            <th class="py-1.5 pr-3">Periode</th>
            <th class="pr-3">Status</th>
            <th class="pr-3 text-right">Einnahmen</th>
            <th class="pr-3 text-right">Ausgaben</th>
            <th class="pr-3 text-right">Sparquote</th>
            <th class="text-right">CO₂</th>
          </tr>
          ${history.map(h => {
            const s = h.snapshot || {};
            return `
              <tr class="border-b border-zinc-800/60">
                <td class="py-1.5 pr-3 font-mono text-zinc-200">${esc(h.period)}</td>
                <td class="pr-3">
                  <span class="px-1.5 py-0.5 rounded text-[10px] ${h.status === 'closed' ? 'bg-emerald-950 text-emerald-300 border border-emerald-800/50' : 'bg-zinc-800 text-zinc-300'}">
                    ${esc(h.status)}${h.is_locked ? ' · 🔒' : ''}
                  </span>
                </td>
                <td class="pr-3 text-right font-mono">${eur(s.income || 0)}</td>
                <td class="pr-3 text-right font-mono">${eur(s.expenses || 0)}</td>
                <td class="pr-3 text-right font-mono">${Number(s.savings_rate_pct || 0).toFixed(1)} %</td>
                <td class="text-right font-mono">${Number(s.co2_total_kg || 0).toFixed(1)} kg</td>
              </tr>
            `;
          }).join('')}
        </table>
      </div>
    </div>
  `;
}
