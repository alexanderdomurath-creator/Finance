// closingSteps/stepFinalize.js – Abschluss & Snapshot (period_closings) + Periodensperre (fiscal_periods)

const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export function computeFinalizeKpis({ mode, previewKpis, annualPnl }) {
  if (mode === 'annual' && annualPnl) {
    const income = Number(annualPnl.incomeTotal || 0);
    const expenses = Number(annualPnl.expenseTotal || 0);
    const net = r2(income - expenses);
    const savingsRatePct = income > 0 ? Math.round(((net / income) * 100) * 10) / 10 : 0;
    return { income, expenses, net, savingsRatePct };
  }
  const k = previewKpis || {};
  const income = Number(k.income || 0);
  const expenses = Number(k.expenses || 0);
  const net = k.net != null
    ? Number(k.net)
    : (k.savings != null ? Number(k.savings) : r2(income - expenses));
  const savingsRatePct = income > 0 ? Math.round(((net / income) * 100) * 10) / 10 : 0;
  return { income, expenses, net, savingsRatePct };
}

export const stepFinalize = {
  id: 'finalize',
  title: 'Abschluss',
  subtitle: 'Kennzahlen-Snapshot speichern & Periode abschließen',

  evaluate(ctx) {
    if (ctx.mode === 'annual') {
      if (ctx.annual?.yearLocked) return { status: 'ok', badge: 'Gesperrt 🔒' };
      if (ctx.preview.closing?.status === 'closed') return { status: 'ok', badge: '12 abgesch.' };
      return { status: 'warn', badge: 'Offen' };
    }
    const closing = ctx.preview.closing;
    if (closing?.status === 'closed') {
      return { status: 'ok', badge: 'Abgeschlossen' };
    }
    return { status: 'warn', badge: 'Offen' };
  },

  render(container, ctx) {
    const { esc, eur } = ctx;
    const isAnnual = ctx.mode === 'annual';
    const year = ctx.year;
    const rawKpis = ctx.preview.kpis || {};
    const { income, expenses, net, savingsRatePct } = computeFinalizeKpis({
      mode: ctx.mode,
      previewKpis: rawKpis,
      annualPnl: ctx.annual?.pnl
    });
    const closing = ctx.preview.closing;
    const isClosed = closing?.status === 'closed';
    const has4990 = (rawKpis.open_4990_count || 0) > 0;
    const yearLocked = Boolean(ctx.annual?.yearLocked);
    const hasFiscalTable = ctx.annual?.fiscalTableAvailable !== false;
    const svDoc = ctx.annual?.existingSvDoc;
    const savingsRateText = `${savingsRatePct.toFixed(1).replace('.', ',')} %`;

    container.innerHTML = `
      <div class="space-y-4">
        <div>
          <h3 class="text-base font-semibold text-white">
            ${isAnnual ? `Jahresabschluss GJ ${esc(year)}` : `Abschluss &amp; Kennzahlen-Snapshot (${esc(ctx.period)})`}
          </h3>
          <p class="text-xs text-zinc-400">
            ${isAnnual
              ? `Jahresabschluss für GJ ${esc(year)} speichern (${esc(ctx.period)})${hasFiscalTable ? ` und das Geschäftsjahr über <code class="text-zinc-300">fiscal_periods</code> gegen nachträgliche Buchungen sperren.` : '.'}`
              : `Friert die Kennzahlen für ${esc(ctx.period)} in <code class="text-zinc-300">period_closings</code> ein.`}
          </p>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
          ${kpiCard('Einnahmen', eur(income), 'text-emerald-400')}
          ${kpiCard('Ausgaben', eur(expenses), 'text-zinc-100')}
          ${kpiCard('Netto / Ergebnis', `${net > 0 ? '+' : ''}${eur(net)}`, net >= 0 ? 'text-emerald-400' : 'text-red-400')}
          ${kpiCard('Sparquote', savingsRateText, savingsRatePct >= 0 ? 'text-white' : 'text-red-400')}
        </div>

        ${has4990 ? `
          <div class="bg-amber-950/40 border border-amber-700/50 rounded-lg p-3 text-xs text-amber-200">
            Hinweis: Auf Konto <code class="font-mono">4990</code> sind in ${esc(ctx.period)} noch ${rawKpis.open_4990_count} Positionen offen. Der Abschluss ist möglich, sollte aber idealerweise erst nach Klärung erfolgen.
          </div>
        ` : ''}

        ${isAnnual ? `
          <div class="bg-indigo-950/30 border border-indigo-800/50 rounded-xl p-4 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div class="text-sm font-semibold text-white">Periodensperre Geschäftsjahr ${esc(year)} (analog SAP OB52)</div>
                <div class="text-xs text-zinc-400 mt-0.5">
                  ${yearLocked
                    ? `Das Geschäftsjahr <code class="font-mono text-indigo-300">${esc(year)}</code> ist final abgeschlossen und gesperrt. Neue Buchungen, Importe und Edits werden blockiert.`
                    : `Wird beim Klick auf <strong class="text-zinc-200">„Jahr ${esc(year)} abschließen“</strong> automatisch aktiviert – blockiert danach neue Buchungen, CSV-Importe und Reklassifizierungen im Jahr ${esc(year)}.`}
                </div>
              </div>
              <div class="flex items-center gap-2">
                <span class="px-2.5 py-1 rounded-lg text-xs font-medium ${yearLocked ? 'bg-indigo-900/70 text-indigo-200 border border-indigo-600/60' : 'bg-zinc-900 text-zinc-400 border border-zinc-700'}">
                  ${yearLocked ? '🔒 Gesperrt' : 'Offen'}
                </span>
                ${yearLocked && hasFiscalTable ? `
                  <button type="button" id="btn-reopen-year" class="px-3 py-1.5 text-xs rounded-lg border border-zinc-700 hover:bg-zinc-800 text-zinc-200">
                    Jahr wieder öffnen
                  </button>
                ` : ''}
              </div>
            </div>

            ${!hasFiscalTable ? `
              <div class="bg-amber-950/40 border border-amber-700/50 rounded-lg p-2.5 text-xs text-amber-300">
                Tabelle <code class="font-mono">fiscal_periods</code> existiert noch nicht in Supabase. Bitte zuerst <code class="font-mono">supabase/year-end-closing.sql</code> im SQL-Editor ausführen.
              </div>
            ` : ''}
          </div>
        ` : ''}

        <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3 space-y-3">
          <textarea id="closing-notes" rows="2" placeholder="Abschlussnotiz (optional)…" class="w-full bg-zinc-900 border border-zinc-800 rounded px-3 py-2 text-xs text-zinc-200">${esc(closing?.notes || '')}</textarea>
          <div class="flex flex-wrap items-center justify-between gap-3">
            ${isAnnual ? `
              <span class="text-xs text-zinc-400">
                ${yearLocked
                  ? `GJ ${esc(year)} ist gesperrt. Der Button aktualisiert nur den Abschluss-Snapshot für ${esc(ctx.period)}.`
                  : `Speichert den Abschluss-Snapshot (${esc(ctx.period)})${hasFiscalTable ? ` und sperrt GJ ${esc(year)} in <code class="text-zinc-300">fiscal_periods</code>` : ''}.`}
              </span>
              <div class="flex gap-2">
                <button type="button" id="btn-close-year" class="px-4 py-2 text-sm font-semibold rounded-xl stash-brand-grad transition hover:opacity-90">
                  ${yearLocked && isClosed ? 'Snapshot aktualisieren' : `Jahr ${esc(year)} abschließen`}
                </button>
              </div>
            ` : `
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
                <button type="button" id="btn-close-period" class="px-4 py-2 text-sm font-semibold rounded-xl stash-brand-grad transition hover:opacity-90">
                  ${isClosed ? 'Snapshot aktualisieren' : 'Monat abschließen'}
                </button>
              </div>
            `}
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

    container.querySelector('#btn-close-year')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const notes = container.querySelector('#closing-notes')?.value.trim() || null;
        const { error } = await ctx.sb.rpc('fin_close_period', {
          p_period: ctx.period,
          p_checklist: ctx.checklist,
          p_lock: true,
          p_notes: notes
        });
        if (error) throw error;

        if (hasFiscalTable && !yearLocked) {
          const { error: fpErr } = await ctx.sb
            .from('fiscal_periods')
            .upsert({
              period: String(year),
              year: Number(year),
              status: 'closed',
              closed_at: new Date().toISOString(),
              closing_belnr: svDoc ? `SV-${year}-001` : null,
              closing_doc_id: svDoc?.id || null,
              notes,
              updated_at: new Date().toISOString()
            }, { onConflict: 'user_id,period' });
          if (fpErr) throw fpErr;
          ctx.ledger?.invalidatePeriodCache?.();
        }

        ctx.toast(
          yearLocked && isClosed
            ? `Snapshot für ${ctx.period} aktualisiert`
            : `Geschäftsjahr ${year} erfolgreich abgeschlossen${hasFiscalTable ? ' und gesperrt' : ''}.`
        );
        await ctx.refresh();
      } catch (err) {
        ctx.toast('Jahresabschluss fehlgeschlagen: ' + (err.message || err));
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

    container.querySelector('#btn-reopen-year')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const { error } = await ctx.sb
          .from('fiscal_periods')
          .upsert({
            period: String(year),
            year: Number(year),
            status: 'open',
            closed_at: null,
            updated_at: new Date().toISOString()
          }, { onConflict: 'user_id,period' });
        if (error) throw error;
        ctx.ledger?.invalidatePeriodCache?.();
        ctx.toast(`Geschäftsjahr ${year} wurde wieder geöffnet.`);
        await ctx.refresh();
      } catch (err) {
        ctx.toast('Wiederöffnen fehlgeschlagen: ' + (err.message || err));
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