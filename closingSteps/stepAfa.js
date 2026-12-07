// closingSteps/stepAfa.js – Anlagen-Abschreibung (AfA / FI-AA) für den Abschlussmonat
import { callWithRetry } from '../ledger.js';

export const stepAfa = {
  id: 'afa_run',
  title: 'Anlagen-AfA',
  subtitle: 'Planmäßige monatliche Abschreibung (4800 an 15xx)',

  evaluate(ctx) {
    const afa = ctx.afa || { rows: [], total: 0, existingDoc: null };
    if (afa.existingDoc) {
      return { status: 'ok', badge: 'Gebucht' };
    }
    if (!afa.rows.length || afa.total <= 0) {
      return { status: 'ok', badge: '0,00 €' };
    }
    if (ctx.checklist.afa_run?.confirmed) {
      return { status: 'ok', badge: 'Geprüft' };
    }
    return { status: 'warn', badge: `${afa.rows.length} offen` };
  },

  render(container, ctx) {
    const { esc, eur, accounts } = ctx;
    const afa = ctx.afa || { period: ctx.period, monthEnd: null, rows: [], total: 0, existingDoc: null };
    const existing = afa.existingDoc;
    const has4800 = (accounts || []).some(a => a.id === '4800');
    const isLocked = ctx.preview?.closing?.status === 'closed' && ctx.preview?.closing?.is_locked;

    container.innerHTML = `
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-base font-semibold text-white">Anlagen-Abschreibung (AfA) – ${esc(ctx.period)}</h3>
            <p class="text-xs text-zinc-400">
              Lineare Monats-AfA aktiver Sachwerte aus <code class="text-zinc-300">fin_assets</code> zum Stichtag ${esc(afa.monthEnd || ctx.period)}.
            </p>
          </div>
          ${existing ? `
            <span class="px-2.5 py-1 rounded-lg bg-emerald-950/60 border border-emerald-700/60 text-xs text-emerald-300 font-medium">
              ✓ Bereits gebucht (${esc(existing.posting_date)})
            </span>
          ` : ''}
        </div>

        ${existing ? `
          <div class="bg-emerald-950/30 border border-emerald-800/50 rounded-lg p-3 text-xs text-emerald-200 flex flex-wrap items-center justify-between gap-2">
            <span>
              AfA-Beleg <code class="font-mono">${esc(existing.raw_hash)}</code> über
              <strong class="font-mono">${eur(existing.total_amount)}</strong> wurde bereits gebucht (Status: ${esc(existing.status)}).
            </span>
          </div>
        ` : ''}

        ${!has4800 && afa.rows.length ? `
          <div class="bg-amber-950/40 border border-amber-700/50 rounded-lg p-3 text-xs text-amber-300">
            Konto <code class="font-mono">4800</code> (Abschreibungen) fehlt im aktiven Kontenrahmen. Bitte zuerst im Tab „Konten“ anlegen.
          </div>
        ` : ''}

        ${!afa.rows.length ? `
          <div class="bg-zinc-950/70 border border-zinc-800 rounded-lg p-4 text-xs text-zinc-400">
            Für ${esc(ctx.period)} fallen keine planmäßigen Abschreibungen auf aktive Sachwerte an.
          </div>
        ` : `
          <div class="bg-zinc-950/70 border border-zinc-800 rounded-lg overflow-x-auto">
            <table class="w-full text-xs">
              <thead class="text-zinc-400 border-b border-zinc-800">
                <tr>
                  <th class="text-left px-3 py-2 font-medium">Sachwert</th>
                  <th class="text-left px-3 py-2 font-medium">Soll / Haben</th>
                  <th class="text-right px-3 py-2 font-medium">Monat</th>
                  <th class="text-right px-3 py-2 font-medium">AfA-Betrag</th>
                  <th class="text-right px-3 py-2 font-medium">Restbuchwert</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-zinc-800/70">
                ${afa.rows.map(r => `
                  <tr>
                    <td class="px-3 py-2 text-zinc-100">${esc(r.name)}</td>
                    <td class="px-3 py-2 font-mono text-zinc-400">${esc(r.depreciationAccount)} → ${esc(r.assetAccount)}</td>
                    <td class="px-3 py-2 text-right font-mono text-zinc-400">${r.monthNumber}/${r.usefulLifeMonths}</td>
                    <td class="px-3 py-2 text-right font-mono text-amber-300">${eur(r.amount)}</td>
                    <td class="px-3 py-2 text-right font-mono text-zinc-300">${eur(r.remainingAfter)}</td>
                  </tr>
                `).join('')}
              </tbody>
              <tfoot class="border-t border-zinc-700 bg-zinc-900/50">
                <tr>
                  <td colspan="3" class="px-3 py-2 font-medium text-zinc-200">Gesamt-AfA ${esc(ctx.period)}</td>
                  <td class="px-3 py-2 text-right font-mono font-semibold text-white">${eur(afa.total)}</td>
                  <td></td>
                </tr>
              </tfoot>
            </table>
          </div>
        `}

        ${!existing && afa.rows.length > 0 ? `
          <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span class="text-xs text-zinc-500">
              Idempotenter Sammelbeleg (<code class="font-mono">raw_hash: afa:${esc(ctx.period)}</code>)
            </span>
            <button
              type="button"
              id="btn-post-afa"
              ${!has4800 || isLocked ? 'disabled' : ''}
              class="px-4 py-2 text-sm font-medium rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white"
            >
              AfA-Lauf buchen (${eur(afa.total)})
            </button>
          </div>
        ` : ''}
      </div>
    `;

    container.querySelector('#btn-post-afa')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Buche AfA…';

      try {
        const rawHash = `afa:${ctx.period}`;

        const debitByAcc = new Map();
        const creditItems = [];
        for (const r of afa.rows) {
          debitByAcc.set(
            r.depreciationAccount,
            Math.round(((debitByAcc.get(r.depreciationAccount) || 0) + r.amount) * 100) / 100
          );
          creditItems.push({
            account_id: r.assetAccount,
            amount: -r.amount,
            description: `AfA ${ctx.period}: ${r.name} (${r.monthNumber}/${r.usefulLifeMonths})`
          });
        }

        const debitItems = [...debitByAcc.entries()].map(([accountId, sum]) => ({
          account_id: accountId,
          amount: sum,
          description: `Planmäßige Abschreibung Sachanlagen ${ctx.period}`
        }));

        const { error } = await callWithRetry(
          () => ctx.sb.rpc('fin_post_document', {
            p_doc_date: afa.monthEnd,
            p_posting_date: afa.monthEnd,
            p_merchant_id: null,
            p_total_amount: afa.total,
            p_status: 'cleared',
            p_source: 'afa_run',
            p_raw_hash: rawHash,
            p_ember_receipt_id: null,
            p_items: [...debitItems, ...creditItems]
          }),
          { timeoutMs: 20000, retries: 1, label: 'AfA-Lauf buchen' }
        );

        if (error) {
          if (error.code === '23505') {
            ctx.toast(`AfA für ${ctx.period} war bereits gebucht.`);
            await ctx.refresh();
            return;
          }
          throw error;
        }

        ctx.updateChecklist('afa_run', { confirmed: true, raw_hash: rawHash, total: afa.total });
        ctx.toast(`AfA-Lauf ${ctx.period} über ${eur(afa.total)} gebucht.`);
        await ctx.refresh();
      } catch (err) {
        ctx.toast('AfA-Buchung fehlgeschlagen: ' + (err.message || err));
        btn.disabled = false;
        btn.textContent = `AfA-Lauf buchen (${eur(afa.total)})`;
      }
    });
  }
};
