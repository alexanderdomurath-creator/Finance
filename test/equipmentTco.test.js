// test/equipmentTco.test.js – Verifiziert die Aggregationslogik von v_equipment_tco
const assert = require('node:assert/strict');

function computeEquipmentTco(assets, items, documentsById) {
  const activeItems = items.filter((it) => {
    const doc = documentsById.get(it.document_id);
    return doc && doc.status !== 'reversed' && !doc.reversed_by_doc_id && String(it.account_id).startsWith('4');
  });
  return assets.map((a) => {
    const mine = activeItems.filter((it) => it.equipment_id === a.id);
    const sum = (pred) => Number(mine.filter(pred).reduce((s, it) => s + Number(it.amount || 0), 0).toFixed(2));
    const running_auto_cost = sum((it) => it.account_id === '4410');
    const depreciation_cost = sum((it) => it.account_id === '4800');
    const other_expense_cost = sum((it) => it.account_id !== '4410' && it.account_id !== '4800');
    const total_tco = Number((running_auto_cost + depreciation_cost + other_expense_cost).toFixed(2));
    return {
      equipment_id: a.id,
      name: a.name,
      ownership_type: a.ownership_type,
      is_active: a.is_active,
      running_auto_cost,
      depreciation_cost,
      other_expense_cost,
      total_tco
    };
  });
}

const assets = [
  { id: 'eq-bike', name: 'Fahrrad', ownership_type: 'owned', is_active: true },
  { id: 'eq-up', name: 'VW Up', ownership_type: 'shared', is_active: true }
];

const docs = new Map([
  ['d-afa', { id: 'd-afa', posting_date: '2026-12-01', status: 'cleared', reversed_by_doc_id: null }],
  ['d-up', { id: 'd-up', posting_date: '2026-12-10', status: 'cleared', reversed_by_doc_id: null }],
  ['d-ins', { id: 'd-ins', posting_date: '2026-12-12', status: 'cleared', reversed_by_doc_id: null }],
  ['d-rev', { id: 'd-rev', posting_date: '2026-12-15', status: 'reversed', reversed_by_doc_id: 'd-up' }]
]);

const items = [
  // Owned (Fahrrad): AfA 4800 an 1410 (24.00)
  { document_id: 'd-afa', account_id: '4800', amount: 24.00, equipment_id: 'eq-bike' },
  { document_id: 'd-afa', account_id: '1410', amount: -24.00, equipment_id: 'eq-bike' },
  // Shared (VW Up): 4410 mit Reise-Innenauftrag an 1010 (65.50)
  { document_id: 'd-up', account_id: '4410', amount: 65.50, cost_object_id: 'io-10042', equipment_id: 'eq-up' },
  { document_id: 'd-up', account_id: '1010', amount: -65.50, equipment_id: 'eq-up' },
  // Sonstiger Aufwand (4710) auf Fahrrad (10.00)
  { document_id: 'd-ins', account_id: '4710', amount: 10.00, equipment_id: 'eq-bike' },
  { document_id: 'd-ins', account_id: '1010', amount: -10.00, equipment_id: 'eq-bike' },
  // Stornierter Beleg -> darf nicht einfließen
  { document_id: 'd-rev', account_id: '4410', amount: 999.00, equipment_id: 'eq-up' }
];

const rows = computeEquipmentTco(assets, items, docs);
const bike = rows.find((r) => r.equipment_id === 'eq-bike');
const up = rows.find((r) => r.equipment_id === 'eq-up');

assert.equal(bike.running_auto_cost, 0);
assert.equal(bike.depreciation_cost, 24.00);
assert.equal(bike.other_expense_cost, 10.00);
assert.equal(bike.total_tco, 34.00);

assert.equal(up.running_auto_cost, 65.50);
assert.equal(up.depreciation_cost, 0);
assert.equal(up.other_expense_cost, 0);
assert.equal(up.total_tco, 65.50);

console.log('equipmentTco.test.js: OK');
