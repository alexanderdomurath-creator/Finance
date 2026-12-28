// test/orderMerge.test.js – Unit-Tests für Auftragsharmonisierung (orderMergeModal.js + Migration)
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function main() {
  const modUrl = pathToFileURL(path.resolve(__dirname, '..', 'orderMergeModal.js')).href;
  const {
    filterTargetOrders,
    computeMergePreview,
    formatMergeResultMessage
  } = await import(modUrl);

  // 1. filterTargetOrders: nur andere INTERNAL_ORDER-Objekte, sortiert nach code
  const objects = [
    { id: 'cc-1', code: '5000-REISEN', type: 'COST_CENTER', name: 'Reisen' },
    { id: 'pc-1', code: 'PC_BERUF', type: 'PROFIT_CENTER', name: 'Beruf' },
    { id: 'io-3', code: '10003', type: 'INTERNAL_ORDER', name: 'Wien' },
    { id: 'io-1', code: '10001', type: 'INTERNAL_ORDER', name: 'Umzug' },
    { id: 'io-2', code: '10002', type: 'INTERNAL_ORDER', name: 'Umzug Duplikat' }
  ];
  const targets = filterTargetOrders(objects, 'io-2');
  assert.deepStrictEqual(targets.map(o => o.id), ['io-1', 'io-3'], 'Quellauftrag und Nicht-Aufträge müssen ausgeschlossen sein');
  assert.ok(!targets.some(o => o.id === 'io-2'), 'Quellauftrag darf nie als Ziel erscheinen');

  // 2. computeMergePreview: Summenbildung & Rundung
  const preview = computeMergePreview(
    { docIds: new Set(['d1', 'd2']), posCount: 3, total: 120.1 },
    { docIds: new Set(['d3']), posCount: 2, total: 79.2 }
  );
  assert.strictEqual(preview.source.docCount, 2);
  assert.strictEqual(preview.source.posCount, 3);
  assert.strictEqual(preview.source.total, 120.1);
  assert.strictEqual(preview.target.docCount, 1);
  assert.strictEqual(preview.merged.docCount, 3);
  assert.strictEqual(preview.merged.posCount, 5);
  assert.strictEqual(preview.merged.total, 199.3);

  // Leerer Zielauftrag & negative Gutschrift
  const preview2 = computeMergePreview(
    { docCount: 1, posCount: 1, total: -15.55 },
    null
  );
  assert.strictEqual(preview2.target.docCount, 0);
  assert.strictEqual(preview2.merged.total, -15.55);

  // 3. formatMergeResultMessage
  assert.strictEqual(
    formatMergeResultMessage({ moved_entries: 14 }, '10002', '10001'),
    '10002 → 10001: 14 Belegzeilen umgebucht, Quellauftrag gelöscht.'
  );
  assert.strictEqual(
    formatMergeResultMessage({ moved_entries: 1, moved_carbon: 2, moved_time: 3 }, '10002', '10001'),
    '10002 → 10001: 1 Belegzeile umgebucht (inkl. 2 CO₂e, 3 Zeit), Quellauftrag gelöscht.'
  );

  // 4. Migration-Sanity-Check
  const sqlPath = path.resolve(__dirname, '..', 'supabase', 'migrations', '20261228_merge_internal_orders.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');
  for (const needle of [
    'CREATE OR REPLACE FUNCTION public.merge_internal_orders',
    'SECURITY DEFINER',
    'p_source_order_id = p_target_order_id',
    'UPDATE public.fin_document_items',
    'UPDATE public.carbon_ledger',
    'UPDATE public.fin_invoices',
    'UPDATE public.fin_merchants',
    'UPDATE public.time_ledger',
    'DELETE FROM public.fin_cost_objects',
    "'status', 'ok'",
    "'moved_entries'",
    "'deleted_order_id'",
    "'target_order_id'"
  ]) {
    assert.ok(sql.includes(needle), `Migration fehlt erwarteter Baustein: ${needle}`);
  }

  console.log('test/orderMerge.test.js OK');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
