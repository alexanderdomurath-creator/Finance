'use strict';
const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');

(async () => {
  const modUrl = pathToFileURL(path.resolve(__dirname, '../closingSteps/stepInventory1400.js')).href;
  const {
    EMBER_START_PERIOD,
    isBeforeEmberStart,
    formatPeriodEnd,
    getPriceBasis,
    formatPriceBasis,
    normalizeInventoryPreview,
    stepInventory1400
  } = await import(modUrl);

  // 1. Stichtags- / Perioden-Guard
  assert.strictEqual(EMBER_START_PERIOD, '2026-11');
  assert.strictEqual(isBeforeEmberStart('2023-12'), true);
  assert.strictEqual(isBeforeEmberStart('2026-10'), true);
  assert.strictEqual(isBeforeEmberStart('2026-11'), false);
  assert.strictEqual(isBeforeEmberStart('2026-12'), false);
  assert.strictEqual(formatPeriodEnd('2023-12'), '31.12.2023');
  assert.strictEqual(formatPeriodEnd('2026-11'), '30.11.2026');

  const livePayload = {
    materials_active: true,
    materials_value: 25368.48,
    ledger_balance_1400: 0,
    top_materials: [
      { id: 'm1', name: 'Bio-Erdnussmus', base_unit: 'g', stock_quantity: 2195, moving_avg_price: 1.3979, stock_value: 3068.39 },
      { id: 'm2', name: 'My Veggie Tofu', base_unit: 'g', stock_quantity: 800, moving_avg_price: 1.145, stock_value: 916.00 }
    ]
  };

  // In GJ 2023: keine ember-Materialien, 0 Stichproben
  const norm2023 = normalizeInventoryPreview(livePayload, '2023-12');
  assert.strictEqual(norm2023.notRelevant, true);
  assert.strictEqual(norm2023.active, false);
  assert.strictEqual(norm2023.topMaterials.length, 0);
  assert.strictEqual(norm2023.materialsValue, 0);

  const ev2023 = stepInventory1400.evaluate({
    period: '2023-12',
    checklist: {},
    preview: { inventory_1400: livePayload }
  });
  assert.deepStrictEqual(ev2023, { status: 'ok', badge: '0 Stichproben' });

  // 2. Preisbasis-Normalisierung (alte RPC ohne price_basis)
  assert.strictEqual(getPriceBasis({ base_unit: 'g' }), 100);
  assert.strictEqual(getPriceBasis({ base_unit: 'ml' }), 100);
  assert.strictEqual(getPriceBasis({ base_unit: 'Stk' }), 1);
  assert.strictEqual(getPriceBasis({ base_unit: 'PORTION', yield_quantity: 1 }), 1);
  assert.strictEqual(getPriceBasis({ base_unit: 'g', price_basis: 100 }), 100);
  assert.strictEqual(formatPriceBasis(100, 'g'), '100g');
  assert.strictEqual(formatPriceBasis(100, 'ml'), '100ml');
  assert.strictEqual(formatPriceBasis(1, 'Stk'), 'Stk.');

  const norm2026OldRpc = normalizeInventoryPreview(livePayload, '2026-12');
  assert.strictEqual(norm2026OldRpc.active, true);
  assert.strictEqual(norm2026OldRpc.isEstimatedTotal, true);
  assert.strictEqual(norm2026OldRpc.topMaterials[0].stock_value, 30.68);
  assert.strictEqual(norm2026OldRpc.topMaterials[0].price_basis_label, '100g');
  assert.strictEqual(norm2026OldRpc.topMaterials[1].stock_value, 9.16);
  assert.strictEqual(norm2026OldRpc.materialsValue, 39.84);

  // Neue RPC mit materials_value_basis: 'yield_quantity' -> nicht doppelt teilen!
  const newRpcPayload = {
    materials_active: true,
    materials_value: 253.68,
    materials_value_basis: 'yield_quantity',
    ledger_balance_1400: 250,
    top_materials: [
      { id: 'm1', name: 'Bio-Erdnussmus', base_unit: 'g', yield_quantity: 100, price_basis: 100, stock_quantity: 2195, moving_avg_price: 1.3979, stock_value: 30.68 },
      { id: 'm3', name: 'Seife', base_unit: 'Stk', yield_quantity: 100, price_basis: 1, stock_quantity: 3, moving_avg_price: 2.5, stock_value: 7.5 }
    ]
  };
  const norm2026NewRpc = normalizeInventoryPreview(newRpcPayload, '2026-12');
  assert.strictEqual(norm2026NewRpc.isEstimatedTotal, false);
  assert.strictEqual(norm2026NewRpc.materialsValue, 253.68);
  assert.strictEqual(norm2026NewRpc.topMaterials[0].stock_value, 30.68);
  assert.strictEqual(norm2026NewRpc.topMaterials[1].stock_value, 7.5);
  assert.strictEqual(norm2026NewRpc.topMaterials[1].price_basis_label, 'Stk.');

  // 3. Wording: kein "Amber" in subtitle
  assert.strictEqual(/amber/i.test(stepInventory1400.subtitle), false);
  assert.strictEqual(/ember/.test(stepInventory1400.subtitle), true);

  console.log('inventory1400.test.js: all checks passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
