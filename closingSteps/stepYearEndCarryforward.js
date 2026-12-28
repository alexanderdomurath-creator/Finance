// closingSteps/stepYearEndCarryforward.js – Ergebnisvortrag & Saldovortrag (Belegtyp SV, analog SAP F.16)
import { callWithRetry } from '../ledger.js';
import { confirmDialog } from '../confirmDialog.js?v=20261228-006';

export const stepYearEndCarryforward = {
  id: 'year_end_sv',
  title: 'Saldovortrag SV',
  subtitle: 'GuV-Abschluss & Vortrag auf Konto 2010',

  evaluate(ctx) {
    const existing = ctx.annual?.existingSvDoc;
    if (existing) {
      return { status: 'ok', badge: 'SV gebucht' };
    }
    const sv = ctx.annual?.svPreview;
    if (!sv || !sv.items?.length) {
      return { status: 'ok', badge: '0,00 €' };
    }
    if (!ctx.annual?.carryforwardAccount) {
      return { status: 'blocker', badge: 'Kto 2010 fehlt' };
    }
    return { status: 'warn', badge: 'SV offen' };
  },

  render(container, ctx) {
    const { esc, eur } = ctx;
    const year = ctx.year;
    const nextYear = String(Number(year) + 1);
    const annual = ctx.annual || {};
    const pnl = annual.pnl || { incomeTotal: 0, expenseTotal: 0, netResult: 0, incomeRows: [], expenseRows: [] };
    const sv = annual.svPreview;
    const existing = annual.existingSvDoc;
    const targetAcc = annual.carryforwardAccount;
    const isLocked = Boolean(annual.yearLocked);
    const isBalanced = sv ? Math.abs(sv.balanceDiff) < 0.005 : true;

    container.innerHTML = `
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-base font-semibold text-white">Ergebnisvortrag &amp; Saldovortrag (Belegtyp SV) – GJ ${esc(year)}</h3>
            <p class="text-xs text-zinc-400">
              Gebündelte Abschlussbuchung zum <code class="font-mono text-zinc-300">31.12.${esc(year)}</code>: GuV-Konten (<code class="text-zinc-300">3xxx</code>/<code class="text-zinc-300">4xxx</code>) starten ab <code class="font-mono text-zinc-300">01.01.${esc(nextYear)}</code> bei <code class="font-mono text-zinc-300">0,00 €</code>, ohne die Detailhistorie im Vorjahr zu überschreiben.
            </p>
          </div>
          ${existing ? `
            <span class="px-2.5 py-1 rounded-lg bg-indigo-950/60 border border-indigo-700/60 text-xs text-indigo-300 font-medium">
              ✓ SV-Beleg gebucht (${esc(existing.posting_date)})
            </span>
          ` : ''}
        </div>

        <!-- Live GuV KPIs -->
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div class="bg-zinc-950 border border-zinc-800 rounded-xl p-3">
            <div class="text-[11px] text-zinc-400">Summe Erträge (3xxx)</div>
            <div class="text-lg font-mono font-semibold text-emerald-400 mt-1">${eur(pnl.incomeTotal || 0)}</div>
            <div class="text-[11px] text-zinc-500 mt-0.5">${pnl.incomeRows?.length || 0} bebuchte Ertragskonten</div>
          </div>
          <div class="bg-zinc-950 border border-zinc-800 rounded-xl p-3">
            <div class="text-[11px] text-zinc-400">Summe Aufwendungen (4xxx)</div>
            <div class="text-lg font-mono font-semibold text-amber-300 mt-1">${eur(pnl.expenseTotal || 0)}</div>
            <div class="text-[11px] text-zinc-500 mt-0.5">${pnl.expenseRows?.length || 0} bebuchte Aufwandskonten</div>
          </div>
          <div class="bg-zinc-950 border border-zinc-800 rounded-xl p-3">
            <div class="text-[11px] text-zinc-400">${(pnl.netResult || 0) >= 0 ? 'Jahresüberschuss' : 'Jahresfehlbetrag'}</div>
            <div class="text-lg font-mono font-semibold ${(pnl.netResult || 0) >= 0 ? 'text-emerald-300' : 'text-red-400'} mt-1">${eur(pnl.netResult || 0)}</div>
            <div class="text-[11px] text-zinc-500 mt-0.5">
              Zielkonto: ${targetAcc ? `<code class="font-mono text-zinc-300">${esc(targetAcc.id)} – ${esc(targetAcc.name)}</code>` : '<span class="text-red-400">fehlt (2010 unter 2000)</span>'}
            </div>
          </div>
        </div>

        ${!targetAcc ? `
          <div class="bg-red-950/40 border border-red-800/60 rounded-lg p-3 text-xs text-red-200">
            <strong>Sammelkonto-Schutz:</strong> Es wurde kein bebuchbares Ergebnisvortragskonto unter <code class="font-mono">2000</code> gefunden.
            Bitte führe zuerst die Migration <code class="font-mono">supabase/year-end-closing.sql</code> aus (oder lege Konto <code class="font-mono">2010 Ergebnisvortrag</code> im Tab „Konten“ an).
          </div>
        ` : ''}

        ${existing ? `
          <div class="bg-indigo-950/30 border border-indigo-800/50 rounded-lg p-3 text-xs text-indigo-200 flex flex-wrap items-center justify-between gap-3">
            <span>
              Aktive Saldovortragsbuchung <code class="font-mono">${esc(existing.raw_hash)}</code> über
              <strong class="font-mono">${eur(existing.total_amount)}</strong> existiert bereits (Idempotenz aktiv – keine Doppelbuchung möglich).
            </span>
            <button type="button" id="btn-replace-sv" ${isLocked ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 disabled:opacity-40">
              Per Storno &amp; Neuaufbau ersetzen
            </button>
          </div>
        ` : ''}

        ${sv && sv.items?.length ? `
          <div class="bg-zinc-950/70 border border-zinc-800 rounded-xl overflow-hidden">
            <div class="px-3 py-2 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span class="font-medium text-zinc-200">Vorschau SV-Beleg (<code class="font-mono text-indigo-300">SV-${esc(year)}-001</code> · Stichtag 31.12.${esc(year)})</span>
              <span class="font-mono ${isBalanced ? 'text-emerald-400' : 'text-red-400'}">
                Soll ${eur(sv.debitTotal)} = Haben ${eur(sv.creditTotal)}
              </span>
            </div>
            <div class="overflow-x-auto max-h-80 overflow-y-auto">
              <table class="w-full text-xs">
                <thead class="text-zinc-400 bg-zinc-900/70 border-b border-zinc-800 sticky top-0">
                  <tr>
                    <th class="text-left px-3 py-2 font-medium">Konto</th>
                    <th class="text-left px-3 py-2 font-medium hidden sm:table-cell">Buchungstext</th>
                    <th class="text-right px-3 py-2 font-medium">Soll</th>
                    <th class="text-right px-3 py-2 font-medium">Haben</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-zinc-800/70">
                  ${sv.items.map(it => `
                    <tr class="${it.account_id === targetAcc?.id ? 'bg-indigo-950/20 font-medium' : ''}">
                      <td class="px-3 py-2 font-mono text-zinc-200">${esc(it.account_id)} <span class="font-sans text-zinc-400">${esc(it.account_name || '')}</span></td>
                      <td class="px-3 py-2 text-zinc-400 hidden sm:table-cell">${esc(it.description)}</td>
                      <td class="px-3 py-2 text-right font-mono text-amber-300">${it.amount > 0 ? eur(it.amount) : '–'}</td>
                      <td class="px-3 py-2 text-right font-mono text-emerald-400">${it.amount < 0 ? eur(Math.abs(it.amount)) : '–'}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>
        ` : `
          <div class="bg-zinc-950/70 border border-zinc-800 rounded-lg p-4 text-xs text-zinc-400">
            Für das Geschäftsjahr ${esc(year)} liegen keine offenen GuV-Salden vor.
          </div>
        `}

        ${!existing && sv && sv.items?.length ? `
          <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span class="text-xs text-zinc-500">
              Idempotenter Abschlussbeleg (<code class="font-mono">raw_hash: sv:${esc(year)}</code>)
            </span>
            <button type="button" id="btn-post-sv" ${!targetAcc || !isBalanced || isLocked ? 'disabled' : ''} class="px-4 py-2 text-sm font-semibold rounded-xl stash-brand-grad transition hover:opacity-90 disabled:opacity-40">
              Saldovortrag SV-${esc(year)}-001 buchen
            </button>
          </div>
        ` : ''}
      </div>
    `;

    const postSv = async () => {
      const payload = ctx.annual?.svPreview;
      if (!payload || !payload.items?.length) throw new Error('Keine GuV-Positionen zum Vortrag vorhanden.');
      if (Math.abs(payload.balanceDiff) >= 0.005) throw new Error('SV-Beleg ist nicht ausgeglichen (Soll != Haben).');
      await ctx.ledger.assertPeriodOpen(payload.postingDate);

      const { data: docId, error } = await callWithRetry(
        () => ctx.sb.rpc('fin_post_document', {
          p_doc_date: payload.docDate,
          p_posting_date: payload.postingDate,
          p_merchant_id: null,
          p_total_amount: payload.totalAmount,
          p_status: 'cleared',
          p_source: payload.source,
          p_raw_hash: payload.rawHash,
          p_ember_receipt_id: null,
          p_items: payload.items.map(it => ({
            account_id: it.account_id,
            amount: it.amount,
            description: it.description
          }))
        }),
        { timeoutMs: 20000, retries: 0, label: 'Saldovortrag buchen' }
      );
      if (error) {
        if (error.code === '23505') {
          ctx.toast(`Saldovortrag für ${year} existiert bereits.`);
          return null;
        }
        throw error;
      }
      return docId;
    };

    container.querySelector('#btn-post-sv')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Buche SV…';
      try {
        await postSv();
        ctx.updateChecklist('year_end_sv', { confirmed: true, raw_hash: `sv:${year}`, belnr: `SV-${year}-001` });
        ctx.toast(`Saldovortrag SV-${year}-001 erfolgreich gebucht.`);
        await ctx.refresh();
      } catch (err) {
        ctx.toast('Saldovortrag fehlgeschlagen: ' + (err.message || err));
        btn.disabled = false;
        btn.textContent = `Saldovortrag SV-${year}-001 buchen`;
      }
    });

    container.querySelector('#btn-replace-sv')?.addEventListener('click', async (e) => {
      const ok = await confirmDialog({
        title: `Saldovortrag ${year} neu aufbauen?`,
        message: `Die bestehende SV-Buchung (${existing.raw_hash}) wird storniert und anschließend mit den aktuellen GuV-Salden für ${year} neu gebucht.`,
        confirmLabel: 'Stornieren & neu buchen',
        danger: true
      });
      if (!ok) return;
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Ersetze…';
      try {
        await ctx.ledger.assertPeriodOpen(`${year}-12-31`);
        const { error: revErr } = await callWithRetry(
          () => ctx.sb.rpc('fin_reverse_document', { p_doc_id: existing.id }),
          { timeoutMs: 15000, retries: 0, label: 'Alten SV-Beleg stornieren' }
        );
        if (revErr) throw revErr;
        await postSv();
        ctx.toast(`Saldovortrag SV-${year}-001 wurde neu aufgebaut.`);
        await ctx.refresh();
      } catch (err) {
        ctx.toast('Neuaufbau fehlgeschlagen: ' + (err.message || err));
        btn.disabled = false;
        btn.textContent = 'Per Storno & Neuaufbau ersetzen';
      }
    });
  }
};