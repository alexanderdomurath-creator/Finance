// closingSteps/stepOpenDocs.js – Schritt 1: Offene ember_receipt-Belege & Bank-Positionen prüfen

export const stepOpenDocs = {
  id: 'open_docs',
  title: 'Offene Belege',
  subtitle: 'Offene Kassenbons (1900) & Bank-Positionen im Monat prüfen',

  evaluate(ctx) {
    const emberCount = ctx.preview.open_ember_docs?.length || 0;
    const bankCount = ctx.preview.open_bank_docs?.length || 0;
    const total = emberCount + bankCount;

    if (total === 0) {
      return { status: 'ok', badge: '0 offen' };
    }
    return { status: 'warn', badge: `${total} offen` };
  },

  render(container, ctx) {
    const { esc, eur } = ctx;
    const emberDocs = ctx.preview.open_ember_docs || [];
    const bankDocs = ctx.preview.open_bank_docs || [];
    const checked = !!ctx.checklist.open_docs?.confirmed;

    container.innerHTML = `
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-base font-semibold text-white">1. Offene Belege &amp; Bank-Abgleich</h3>
            <p class="text-xs text-zinc-400">Offene <code class="text-zinc-300">ember_receipt</code>-Vorerfassungen (Konto 1900) und nicht ausgeglichene Bank-Belege in ${esc(ctx.period)}.</p>
          </div>
          <label class="flex items-center gap-2 text-xs text-zinc-300 bg-zinc-950 border border-zinc-800 px-3 py-1.5 rounded-lg cursor-pointer">
            <input type="checkbox" id="chk-step-open-docs" ${checked ? 'checked' : ''} class="rounded bg-zinc-800 border-zinc-700 text-emerald-500">
            <span>Geprüft / für Abschluss freigegeben</span>
          </label>
        </div>

        ${renderSection('Offene Kassenbons aus Amber/Ember (Konto 1900)', emberDocs, 'ember', esc, eur)}
        ${renderSection('Offene Bank-Positionen im Abschlussmonat', bankDocs, 'bank', esc, eur)}
      </div>
    `;

    container.querySelector('#chk-step-open-docs')?.addEventListener('change', (e) => {
      ctx.updateChecklist('open_docs', { confirmed: e.target.checked });
    });

    container.querySelectorAll('[data-clear-doc]').forEach(btn => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const { error } = await ctx.sb
            .from('fin_documents')
            .update({ status: 'cleared' })
            .eq('id', btn.dataset.clearDoc);
          if (error) throw error;
          ctx.toast('Beleg auf „cleared“ gesetzt');
          await ctx.refresh();
        } catch (err) {
          ctx.toast('Fehler: ' + (err.message || err));
          btn.disabled = false;
        }
      });
    });
  }
};

function renderSection(title, docs, kind, esc, eur) {
  if (!docs.length) {
    return `
      <div class="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3 text-xs text-emerald-400 flex items-center justify-between">
        <span>${esc(title)}</span>
        <span>✓ Keine offenen Positionen</span>
      </div>
    `;
  }

  return `
    <div class="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3">
      <div class="text-xs font-medium text-amber-300 mb-2">${esc(title)} (${docs.length})</div>
      <div class="divide-y divide-zinc-800/80">
        ${docs.map(d => `
          <div class="py-2 flex items-center justify-between gap-3 text-sm">
            <div class="min-w-0">
              <div class="text-zinc-100 truncate">${esc(d.merchant_name || 'Beleg')}</div>
              <div class="text-xs text-zinc-500 font-mono">${esc(d.posting_date)} ${d.notes ? '· ' + esc(d.notes) : ''}</div>
            </div>
            <div class="flex items-center gap-3 shrink-0">
              <span class="font-mono text-zinc-200">${eur(d.total_amount)}</span>
              ${kind === 'ember' ? `
                <button type="button" data-clear-doc="${esc(d.id)}" class="text-xs px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200">
                  Als geklärt markieren
                </button>
              ` : ''}
            </div>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}
