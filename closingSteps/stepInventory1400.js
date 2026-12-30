// closingSteps/stepInventory1400.js – Schritt 3: Inventur-Stichprobe (1400 Vorräte)

export const EMBER_START_PERIOD = '2026-11';

const DISCRETE_UNITS = new Set([
  'stk', 'stk.', 'stück', 'st', 'st.', 'pcs', 'pc',
  'blatt', 'wl', 'tabs', 'tab', 'gänge', 'gang',
  'tropfen', 'hub', 'portion', 'pack', 'pck', 'fl', 'flasche', 'glas', 'dose'
]);

export function isBeforeEmberStart(period) {
  const p = String(period || '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(p)) return false;
  return p < EMBER_START_PERIOD;
}

export function formatPeriodEnd(period) {
  const m = String(period || '').trim().match(/^(\d{4})-(\d{2})$/);
  if (!m) return String(period || '');
  const year = Number(m[1]);
  const month = Number(m[2]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(lastDay).padStart(2, '0')}.${String(month).padStart(2, '0')}.${year}`;
}

export function getPriceBasis(material) {
  const explicitBasis = Number(material?.price_basis);
  if (Number.isFinite(explicitBasis) && explicitBasis > 0) return explicitBasis;

  const unit = String(material?.base_unit || '').trim().toLowerCase();
  if (DISCRETE_UNITS.has(unit)) return 1;

  const yieldQty = Number(material?.yield_quantity);
  if (Number.isFinite(yieldQty) && yieldQty > 0) return yieldQty;

  if (unit === 'g' || unit === 'ml') return 100;
  return 1;
}

export function formatPriceBasis(basis, baseUnit) {
  const unit = String(baseUnit || '').trim();
  const unitLabel = unit || 'Einheit';
  if (basis === 1) {
    return /^stk$/i.test(unitLabel) ? 'Stk.' : unitLabel;
  }
  return `${basis}${unitLabel}`;
}

export function normalizeInventoryPreview(inv, period) {
  const rawInv = inv || {};
  const ledgerBalance = Number(rawInv.ledger_balance_1400 || 0);

  if (isBeforeEmberStart(period)) {
    return {
      active: false,
      notRelevant: true,
      reason: 'before_ember',
      periodEnd: formatPeriodEnd(period),
      materialsValue: 0,
      ledgerBalance,
      topMaterials: [],
      isEstimatedTotal: false
    };
  }

  const rawTop = Array.isArray(rawInv.top_materials) ? rawInv.top_materials : [];
  if (!rawInv.materials_active || !rawTop.length) {
    return {
      active: false,
      notRelevant: false,
      reason: 'empty',
      periodEnd: formatPeriodEnd(period),
      materialsValue: 0,
      ledgerBalance,
      topMaterials: [],
      isEstimatedTotal: false
    };
  }

  const rpcHasBasis = rawInv.materials_value_basis === 'yield_quantity';
  let anyRecalculated = false;

  const topMaterials = rawTop.map((m) => {
    const qty = Number(m.stock_quantity || 0);
    const avgPrice = Number(m.moving_avg_price || 0);
    const priceBasis = getPriceBasis(m);
    const rawValue = Number(m.stock_value || 0);
    const unscaledValue = qty * avgPrice;
    const scaledValue = (qty / priceBasis) * avgPrice;

    let stockValue = rawValue;
    if (
      !rpcHasBasis &&
      m.price_basis == null &&
      priceBasis > 1 &&
      Math.abs(rawValue - unscaledValue) <= Math.max(0.05, Math.abs(unscaledValue) * 0.02)
    ) {
      stockValue = Math.round(scaledValue * 100) / 100;
      anyRecalculated = true;
    }

    return {
      ...m,
      stock_quantity: qty,
      moving_avg_price: avgPrice,
      price_basis: priceBasis,
      price_basis_label: formatPriceBasis(priceBasis, m.base_unit),
      stock_value: stockValue
    };
  });

  topMaterials.sort((a, b) => Number(b.stock_value || 0) - Number(a.stock_value || 0));

  const materialsValue = anyRecalculated
    ? Math.round(topMaterials.reduce((sum, m) => sum + Number(m.stock_value || 0), 0) * 100) / 100
    : Number(rawInv.materials_value || 0);

  return {
    active: true,
    notRelevant: false,
    reason: null,
    periodEnd: formatPeriodEnd(period),
    materialsValue,
    ledgerBalance,
    topMaterials,
    isEstimatedTotal: anyRecalculated
  };
}

export const stepInventory1400 = {
  id: 'inventory_1400',
  title: 'Inventur 1400',
  subtitle: 'Stichprobe der größten Vorratspositionen aus ember',

  evaluate(ctx) {
    const confirmed = !!ctx.checklist.inventory_1400?.confirmed;
    if (confirmed) {
      return { status: 'ok', badge: 'Geprüft' };
    }
    const norm = normalizeInventoryPreview(ctx.preview.inventory_1400, ctx.period);
    if (norm.notRelevant) {
      return {
        status: Math.abs(norm.ledgerBalance) < 0.005 ? 'ok' : 'warn',
        badge: '0 Stichproben'
      };
    }
    const count = norm.topMaterials.length;
    return { status: 'warn', badge: count ? `${count} Stichproben` : 'Manuell' };
  },

  render(container, ctx) {
    const { esc, eur } = ctx;
    const norm = normalizeInventoryPreview(ctx.preview.inventory_1400, ctx.period);
    const top = norm.topMaterials;
    const checkedIds = new Set(ctx.checklist.inventory_1400?.sampled_ids || []);
    const confirmed = !!ctx.checklist.inventory_1400?.confirmed;

    container.innerHTML = `
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-base font-semibold text-white">3. Inventur-Stichprobe (1400 Vorräte)</h3>
            <p class="text-xs text-zinc-400">Abgleich zwischen Buchbestand (<code class="text-zinc-300">1400</code>: ${eur(norm.ledgerBalance)}) und ember-Materialspiegel (${eur(norm.materialsValue)}${norm.isEstimatedTotal ? ' · Stichprobensumme' : ''}).</p>
          </div>
          <label class="flex items-center gap-2 text-xs text-zinc-300 bg-zinc-950 border border-zinc-800 px-3 py-1.5 rounded-lg cursor-pointer">
            <input type="checkbox" id="chk-inv-confirmed" ${confirmed ? 'checked' : ''} class="rounded bg-zinc-800 border-zinc-700 text-emerald-500">
            <span>Stichprobe abgeschlossen</span>
          </label>
        </div>

        ${norm.notRelevant ? `
          <div class="bg-zinc-950/70 border border-zinc-800 rounded-lg p-4 text-xs text-zinc-400 space-y-1">
            <div class="text-zinc-200 font-medium">Nicht relevant (kein ember-Bestand zum Stichtag ${esc(norm.periodEnd)})</div>
            <p>
              Der ember-Materialspiegel wird erst ab <code class="text-zinc-300">${esc(EMBER_START_PERIOD)}</code> geführt.
              Für Periode <code class="text-zinc-300">${esc(ctx.period)}</code> werden daher <code class="text-zinc-300">0 Stichproben</code> angezeigt
              (Buchbestand Konto <code class="text-zinc-300">1400</code>: ${eur(norm.ledgerBalance)}).
            </p>
          </div>
        ` : (norm.active && top.length ? `
          <div class="bg-zinc-950/70 border border-zinc-800 rounded-lg divide-y divide-zinc-800/80">
            ${top.map(m => `
              <label class="p-3 flex items-center justify-between gap-3 cursor-pointer hover:bg-zinc-900/50">
                <div class="flex items-center gap-3 min-w-0">
                  <input type="checkbox" data-mat-id="${esc(m.id)}" ${checkedIds.has(m.id) ? 'checked' : ''} class="inv-sample-chk rounded bg-zinc-800 border-zinc-700 text-emerald-500">
                  <div class="min-w-0">
                    <div class="text-sm text-white truncate">${esc(m.name)}</div>
                    <div class="text-xs text-zinc-500 font-mono">Soll-Bestand: ${Number(m.stock_quantity).toFixed(2)} ${esc(m.base_unit || '')} · Ø ${eur(m.moving_avg_price || 0)}/${esc(m.price_basis_label)}</div>
                  </div>
                </div>
                <span class="font-mono text-sm text-emerald-400 shrink-0">${eur(m.stock_value || 0)}</span>
              </label>
            `).join('')}
          </div>
          ${norm.isEstimatedTotal ? `
            <p class="text-[11px] text-zinc-500">
              Hinweis: Die Positionswerte wurden auf die Preisbasis (<code class="text-zinc-400">100g / 100ml / Stk.</code>) normiert.
              Für den exakten Gesamtwert über alle Artikel bitte die Migration <code class="text-zinc-400">supabase/migrations/20261230_fix_inventory_1400_preview.sql</code> in Supabase ausführen.
            </p>
          ` : ''}
        ` : `
          <div class="bg-zinc-950/70 border border-zinc-800 rounded-lg p-4 text-xs text-zinc-400">
            Der ember-Materialspiegel (<code class="text-zinc-300">materials</code>) enthält zum Stichtag <code class="text-zinc-300">${esc(norm.periodEnd)}</code> keine aktiven Bestände.
            Bitte Bestandswert für Konto <code class="text-zinc-300">1400</code> bei Bedarf manuell in ember prüfen und oben bestätigen.
          </div>
        `)}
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
