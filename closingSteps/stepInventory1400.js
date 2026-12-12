// closingSteps/stepInventory1400.js – Schritt 3: Inventur-Stichprobe (1400 Vorräte)

export const stepInventory1400 = {
  id: 'inventory_1400',
  title: 'Inventur 1400',
  subtitle: 'Stichprobe der größten Vorratspositionen aus Amber',

  evaluate(ctx) {
    const confirmed = !!ctx.checklist.inventory_1400?.confirmed;
    if (confirmed) {
      return { status: 'ok', badge: 'Geprüft' };
    }
    const count = ctx.preview.inventory_1400?.top_materials?.length || 0;
    return { status: 'warn', badge: count ? `${count} Stichproben` : 'Manuell' };
  },

  render(container, ctx) {
    const { esc, eur } = ctx;
    const inv = ctx.preview.inventory_1400 || {};
    const top = inv.top_materials || [];
    const checkedIds = new Set(ctx.checklist.inventory_1400?.sampled_ids || []);
    const confirmed = !!ctx.checklist.inventory_1400?.confirmed;

    container.innerHTML = `
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-base font-semibold text-white">3. Inventur-Stichprobe (1400 Vorräte)</h3>
            <p class="text-xs text-zinc-400">Abgleich zwischen Buchbestand (<code class="text-zinc-300">1400</code>: ${eur(inv.ledger_balance_1400 || 0)}) und Amber-Materialspiegel (${eur(inv.materials_value || 0)}).</p>
          </div>
          <label class="flex items-center gap-2 text-xs text-zinc-300 bg-zinc-950 border border-zinc-800 px-3 py-1.5 rounded-lg cursor-pointer">
            <input type="checkbox" id="chk-inv-confirmed" ${confirmed ? 'checked' : ''} class="rounded bg-zinc-800 border-zinc-700 text-emerald-500">
            <span>Stichprobe abgeschlossen</span>
          </label>
        </div>

        ${inv.materials_active && top.length ? `
          <div class="bg-zinc-950/70 border border-zinc-800 rounded-lg divide-y divide-zinc-800/80">
            ${top.map(m => `
              <label class="p-3 flex items-center justify-between gap-3 cursor-pointer hover:bg-zinc-900/50">
                <div class="flex items-center gap-3 min-w-0">
                  <input type="checkbox" data-mat-id="${esc(m.id)}" ${checkedIds.has(m.id) ? 'checked' : ''} class="inv-sample-chk rounded bg-zinc-800 border-zinc-700 text-emerald-500">
                  <div class="min-w-0">
                    <div class="text-sm text-white truncate">${esc(m.name)}</div>
                    <div class="text-xs text-zinc-500 font-mono">Soll-Bestand: ${Number(m.stock_quantity).toFixed(2)} ${esc(m.base_unit || '')} · Ø ${eur(m.moving_avg_price || 0)}</div>
                  </div>
                </div>
                <span class="font-mono text-sm text-emerald-400 shrink-0">${eur(m.stock_value || 0)}</span>
              </label>
            `).join('')}
          </div>
        ` : `
          <div class="bg-zinc-950/70 border border-zinc-800 rounded-lg p-4 text-xs text-zinc-400">
            Der Material-Spiegel (<code class="text-zinc-300">materials</code>) enthält aktuell keine aktiven Bestände.
            Bitte Bestandswert für Konto <code class="text-zinc-300">1400</code> bei Bedarf manuell in Amber prüfen und oben bestätigen.
          </div>
        `}
      </div>
    `;

    const saveSampleState = () => {
      const sampledIds = [...container.querySelectorAll('.inv-sample-chk:checked')].map(el => el.dataset.matId);
      const allChecked = top.length > 0 && sampledIds.length === top.length;
      const isConfirmed = container.querySelector('#chk-inv-confirmed').checked || allChecked;
      ctx.updateChecklist('inventory_1400', { sampled_ids: sampledIds, confirmed: isConfirmed });
    };

    container.querySelectorAll('.inv-sample-chk').forEach(chk => chk.addEventListener('change', saveSampleState));
    container.querySelector('#chk-inv-confirmed')?.addEventListener('change', (e) => {
      const sampledIds = [...container.querySelectorAll('.inv-sample-chk:checked')].map(el => el.dataset.matId);
      ctx.updateChecklist('inventory_1400', { sampled_ids: sampledIds, confirmed: e.target.checked });
    });
  }
};
