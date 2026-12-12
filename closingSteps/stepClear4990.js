// closingSteps/stepClear4990.js – Schritt 2: Klärungskonto 4990 auf Zielkonto + Kostenstelle/Innenauftrag nullen

const SUMMARY_ACCOUNTS = new Set(['1000', '1100', '1300', '1500', '4300', '4400', '4500', '4600', '4700', '4990']);

export const stepClear4990 = {
  id: 'clear_4990',
  title: 'Klärung 4990',
  subtitle: 'Alle Buchungen auf Konto 4990 im Monat umkontieren',

  evaluate(ctx) {
    const count = ctx.preview.items_4990?.length || 0;
    if (count === 0) {
      return { status: 'ok', badge: '0,00 €' };
    }
    return { status: 'blocker', badge: `${count} offen` };
  },

  render(container, ctx) {
    const { esc, eur } = ctx;
    const items = ctx.preview.items_4990 || [];
    const targetAccounts = (ctx.accounts || []).filter(a => !SUMMARY_ACCOUNTS.has(a.id));
    const costObjects = ctx.costObjects || [];

    const accountOpts = targetAccounts
      .map(a => `<option value="${esc(a.id)}">${esc(a.id)} – ${esc(a.name)}</option>`)
      .join('');

    const costObjOpts = `<option value="">(keine Kostenstelle / Auftrag)</option>` + costObjects
      .map(c => `<option value="${esc(c.id)}">${esc(c.code)} – ${esc(c.name)} (${esc(c.type)})</option>`)
      .join('');

    if (!items.length) {
      container.innerHTML = `
        <div class="space-y-3">
          <h3 class="text-base font-semibold text-white">2. Klärungskonto 4990 nullen</h3>
          <div class="bg-emerald-950/30 border border-emerald-800/50 rounded-lg p-4 text-sm text-emerald-300">
            ✓ Alle Positionen auf Konto <code class="font-mono">4990</code> in ${esc(ctx.period)} sind vollständig geklärt.
          </div>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <div class="space-y-4">
        <div>
          <h3 class="text-base font-semibold text-white">2. Klärungskonto 4990 nullen (${items.length})</h3>
          <p class="text-xs text-zinc-400">Direkt im Wizard auf Zielkonto (ohne Sammelkonten) sowie Kostenstelle / Innenauftrag per Storno &amp; Neu umkontieren.</p>
        </div>

        <div class="space-y-2">
          ${items.map(it => `
            <div data-row-item="${esc(it.item_id)}" class="bg-zinc-950 border border-zinc-800 rounded-lg p-3 space-y-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="min-w-0">
                  <span class="text-xs font-mono text-zinc-400 mr-2">${esc(it.posting_date)}</span>
                  <span class="text-sm font-medium text-white">${esc(it.merchant_name)}</span>
                  <div class="text-xs text-zinc-500 truncate">${esc(it.description || 'Ohne Text')}</div>
                </div>
                <span class="font-mono text-sm font-semibold ${Number(it.amount) >= 0 ? 'text-amber-300' : 'text-emerald-400'}">
                  ${eur(it.amount)}
                </span>
              </div>

              <div class="grid sm:grid-cols-12 gap-2 pt-1">
                <select class="reclass-acc sm:col-span-5 bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 text-xs text-white">
                  <option value="">Zielkonto wählen…</option>
                  ${accountOpts}
                </select>
                <select class="reclass-cost sm:col-span-5 bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 text-xs text-zinc-200">
                  ${costObjOpts}
                </select>
                <button type="button"
                  data-doc-id="${esc(it.document_id)}"
                  data-item-id="${esc(it.item_id)}"
                  class="btn-reclass sm:col-span-2 stash-brand-grad font-semibold transition hover:opacity-90 disabled:opacity-40 text-xs rounded-lg px-3 py-1.5">
                  Umbuchen
                </button>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;

    container.querySelectorAll('.btn-reclass').forEach(btn => {
      btn.addEventListener('click', async () => {
        const row = btn.closest('[data-row-item]');
        const targetAccountId = row.querySelector('.reclass-acc').value;
        const costObjectId = row.querySelector('.reclass-cost').value || null;
        if (!targetAccountId) {
          ctx.toast('Bitte zuerst ein Zielkonto auswählen.');
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Buche…';
        try {
          await ctx.ledger.reclassify4990Item({
            documentId: btn.dataset.docId,
            itemId: btn.dataset.itemId,
            targetAccountId,
            costObjectId
          });
          ctx.toast(`Position auf ${targetAccountId} umgebucht`);
          await ctx.refresh();
        } catch (err) {
          ctx.toast('Umbuchung fehlgeschlagen: ' + (err.message || err));
          btn.disabled = false;
          btn.textContent = 'Umbuchen';
        }
      });
    });
  }
};
