// closingSteps/stepAccruals.js – Abgrenzungen: ARAP (1330) & Rückstellungen / Sonstige Verbindlichkeiten (2120)
import { callWithRetry } from '../ledger.js';

export const stepAccruals = {
  id: 'accruals',
  title: 'Abgrenzungen',
  subtitle: 'ARAP (1330) auflösen & ausstehende Rechnungen (2120) abgrenzen',

  evaluate(ctx) {
    const arap = ctx.annual?.arap || { items: [], totalBalance: 0 };
    if (ctx.checklist.accruals?.confirmed) {
      return { status: 'ok', badge: 'Geprüft' };
    }
    if (!arap.items.length) {
      return { status: 'ok', badge: '0 offen' };
    }
    return { status: 'warn', badge: `${arap.items.length} ARAP` };
  },

  render(container, ctx) {
    const { esc, eur, accounts } = ctx;
    const year = ctx.year;
    const nextYear = String(Number(year) + 1);
    const defaultReleaseDate = `${nextYear}-01-01`;
    const defaultAccrualDate = `${year}-12-31`;
    const arap = ctx.annual?.arap || { items: [], totalBalance: 0 };
    const isLocked = Boolean(ctx.annual?.yearLocked);
    const checked = Boolean(ctx.checklist.accruals?.confirmed);

    const isSummary = (id) => globalThis.FinClosing?.isSummaryAccount
      ? globalThis.FinClosing.isSummaryAccount(id, accounts)
      : false;

    const expenseAccounts = (accounts || []).filter(a => {
      const id = String(a.id || '');
      return /^[4]/.test(id) && id !== '4990' && !isSummary(id);
    });

    const expenseOpts = expenseAccounts
      .map(a => `<option value="${esc(a.id)}">${esc(a.id)} – ${esc(a.name)}</option>`)
      .join('');

    const has2120 = (accounts || []).some(a => String(a.id) === '2120' && !isSummary('2120'));
    const has1330 = (accounts || []).some(a => String(a.id) === '1330' && !isSummary('1330'));

    container.innerHTML = `
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-base font-semibold text-white">Abgrenzungen &amp; ARAP (1330) – GJ ${esc(year)}</h3>
            <p class="text-xs text-zinc-400">
              Offene Posten auf Konto <code class="text-zinc-300">1330</code> anteilig in ${esc(nextYear)} auflösen oder ausstehende Rechnungen (<code class="text-zinc-300">4xxx</code> an <code class="text-zinc-300">2120</code>) abgrenzen.
            </p>
          </div>
          <label class="flex items-center gap-2 text-xs text-zinc-300 bg-zinc-950 border border-zinc-800 px-3 py-1.5 rounded-lg cursor-pointer">
            <input type="checkbox" id="chk-accruals-confirmed" ${checked ? 'checked' : ''} class="rounded bg-zinc-800 border-zinc-700 text-emerald-500">
            <span>Abgrenzungen geprüft</span>
          </label>
        </div>

        <div class="grid gap-4 lg:grid-cols-12">
          <!-- Linke Spalte (Desktop breit): Offene ARAP-Posten 1330 -->
          <div class="lg:col-span-7 space-y-2">
            <div class="flex items-center justify-between bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs">
              <span class="text-zinc-400">Offener ARAP-Saldo (Konto <code class="font-mono text-zinc-200">1330</code>)</span>
              <span class="font-mono font-semibold ${arap.totalBalance > 0.005 ? 'text-amber-300' : 'text-emerald-400'}">${eur(arap.totalBalance || 0)}</span>
            </div>

            ${!has1330 ? `
              <div class="bg-amber-950/30 border border-amber-700/40 rounded-lg p-3 text-xs text-amber-300">
                Konto <code class="font-mono">1330</code> (Aktive Rechnungsabgrenzung) fehlt im aktiven Kontenrahmen. Bitte im Tab „Konten“ oder per Migration <code class="font-mono">supabase/year-end-closing.sql</code> anlegen.
              </div>
            ` : ''}

            ${!arap.items.length ? `
              <div class="bg-emerald-950/20 border border-emerald-800/40 rounded-lg p-4 text-xs text-emerald-300">
                ✓ Keine offenen ARAP-Posten auf Konto <code class="font-mono">1330</code> zum 31.12.${esc(year)}.
              </div>
            ` : `
              <div class="space-y-2">
                ${arap.items.map((it, idx) => `
                  <div data-arap-idx="${idx}" class="bg-zinc-950 border border-zinc-800 rounded-lg p-3 space-y-2.5">
                    <div class="flex flex-wrap items-start justify-between gap-2">
                      <div class="min-w-0">
                        <div class="text-xs font-mono text-zinc-400">${esc(it.posting_date)} · ${esc(it.merchant_name)}</div>
                        <div class="text-sm text-white truncate">${esc(it.description)}</div>
                      </div>
                      <span class="font-mono text-sm font-semibold text-amber-300 shrink-0">${eur(it.amount)}</span>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-12 gap-2">
                      <select class="arap-target sm:col-span-5 bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-white">
                        <option value="">Aufwandskonto (4xxx) wählen…</option>
                        ${expenseOpts}
                      </select>
                      <input type="number" step="0.01" min="0.01" max="${esc(it.amount)}" value="${esc(Number(it.amount).toFixed(2))}" class="arap-amount sm:col-span-2 bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white" title="Auflösungsbetrag (€)">
                      <input type="date" value="${esc(defaultReleaseDate)}" class="arap-date sm:col-span-3 bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-zinc-200" title="Buchungsdatum Folgeperiode">
                      <button type="button" data-arap-release="${idx}" ${isLocked ? 'disabled' : ''} class="sm:col-span-2 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-emerald-300 disabled:opacity-40">
                        Auflösen
                      </button>
                    </div>
                  </div>
                `).join('')}
              </div>
            `}
          </div>

          <!-- Rechte Spalte: Schnellformular manuelle Abgrenzung / Rückstellung -->
          <div class="lg:col-span-5">
            <div class="bg-zinc-950 border border-zinc-800 rounded-xl p-4 space-y-3">
              <div>
                <h4 class="text-sm font-semibold text-white">Schnellformular: Manuelle Abgrenzung</h4>
                <p class="text-[11px] text-zinc-400 mt-0.5">Ausstehende Rechnung / Rückstellung buchen (<code class="text-zinc-300">Soll 4xxx</code> an <code class="text-zinc-300">Haben 2120</code>).</p>
              </div>

              ${!has2120 ? `
                <div class="bg-amber-950/30 border border-amber-700/40 rounded-lg p-2.5 text-[11px] text-amber-300">
                  Konto <code class="font-mono">2120</code> (Sonstige Verbindlichkeiten) fehlt im aktiven Kontenrahmen.
                </div>
              ` : ''}

              <div class="space-y-2.5">
                <div>
                  <label class="block text-[11px] text-zinc-400 mb-1" for="accr-date">Buchungsdatum</label>
                  <input id="accr-date" type="date" value="${esc(defaultAccrualDate)}" class="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs font-mono text-white">
                </div>
                <div>
                  <label class="block text-[11px] text-zinc-400 mb-1" for="accr-expense">Aufwandskonto (Soll 4xxx)</label>
                  <select id="accr-expense" class="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-white">
                    <option value="">Aufwandskonto wählen…</option>
                    ${expenseOpts}
                  </select>
                </div>
                <div>
                  <label class="block text-[11px] text-zinc-400 mb-1" for="accr-amount">Betrag (€)</label>
                  <input id="accr-amount" type="number" step="0.01" min="0.01" placeholder="z. B. 120.00" class="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs font-mono text-white">
                </div>
                <div>
                  <label class="block text-[11px] text-zinc-400 mb-1" for="accr-desc">Buchungstext</label>
                  <input id="accr-desc" type="text" placeholder="z. B. Ausstehende Stromnachzahlung ${esc(year)}" class="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-white">
                </div>
                <button type="button" id="btn-post-accrual" ${isLocked || !has2120 ? 'disabled' : ''} class="w-full py-2 text-xs font-semibold rounded-xl stash-brand-grad transition hover:opacity-90 disabled:opacity-40">
                  Abgrenzung buchen (4xxx → 2120)
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    container.querySelector('#chk-accruals-confirmed')?.addEventListener('change', (e) => {
      ctx.updateChecklist('accruals', { confirmed: e.target.checked });
    });

    container.querySelectorAll('[data-arap-release]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.arapRelease);
        const item = arap.items[idx];
        const row = btn.closest('[data-arap-idx]');
        const targetAcc = row.querySelector('.arap-target').value;
        const amount = Number(row.querySelector('.arap-amount').value);
        const targetDate = row.querySelector('.arap-date').value || defaultReleaseDate;

        if (!targetAcc) return ctx.toast('Bitte zuerst ein Aufwandskonto (4xxx) wählen.');
        if (!Number.isFinite(amount) || amount <= 0) return ctx.toast('Bitte einen gültigen Betrag > 0 angeben.');

        btn.disabled = true;
        btn.textContent = 'Buche…';
        try {
          await ctx.ledger.assertPeriodOpen(targetDate);
          const items = globalThis.FinClosing.buildArapReleaseItems({
            targetExpenseAccountId: targetAcc,
            amount,
            description: `ARAP-Auflösung ${item.description} (${targetDate})`,
            targetDate,
            accounts
          });
          const { error } = await callWithRetry(
            () => ctx.sb.rpc('fin_post_document', {
              p_doc_date: targetDate,
              p_posting_date: targetDate,
              p_merchant_id: null,
              p_total_amount: Math.round(amount * 100) / 100,
              p_status: 'cleared',
              p_source: 'manual',
              p_raw_hash: null,
              p_ember_receipt_id: null,
              p_items: items
            }),
            { timeoutMs: 15000, retries: 0, label: 'ARAP-Auflösung buchen' }
          );
          if (error) throw error;
          ctx.toast(`ARAP-Auflösung über ${eur(amount)} zum ${targetDate} gebucht.`);
          await ctx.refresh();
        } catch (err) {
          ctx.toast('ARAP-Auflösung fehlgeschlagen: ' + (err.message || err));
          btn.disabled = false;
          btn.textContent = 'Auflösen';
        }
      });
    });

    container.querySelector('#btn-post-accrual')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const pDate = container.querySelector('#accr-date').value;
      const expAcc = container.querySelector('#accr-expense').value;
      const amount = Number(container.querySelector('#accr-amount').value);
      const desc = container.querySelector('#accr-desc').value.trim();

      if (!expAcc) return ctx.toast('Bitte ein Aufwandskonto (4xxx) wählen.');
      if (!Number.isFinite(amount) || amount <= 0) return ctx.toast('Bitte einen gültigen Betrag > 0 angeben.');
      if (!desc) return ctx.toast('Bitte einen Buchungstext angeben.');

      btn.disabled = true;
      btn.textContent = 'Buche…';
      try {
        await ctx.ledger.postManualDocument({
          postingDate: pDate,
          docDate: pDate,
          counterparty: 'Jahresabschluss-Abgrenzung',
          purpose: desc,
          debitAccountId: expAcc,
          creditAccountId: '2120',
          amount
        });
        ctx.toast(`Abgrenzung über ${eur(amount)} (${expAcc} an 2120) gebucht.`);
        await ctx.refresh();
      } catch (err) {
        ctx.toast('Abgrenzung fehlgeschlagen: ' + (err.message || err));
        btn.disabled = false;
        btn.textContent = 'Abgrenzung buchen (4xxx → 2120)';
      }
    });
  }
};