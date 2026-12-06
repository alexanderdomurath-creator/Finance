// Ausführen: node test/rules.test.js  (synthetische Beispieldaten)
const assert = require('assert');
const R = require('../rules.js');

assert.ok(R.tokens('2× USB-Kabel Typ C für Handy, 100 Stück').includes('kabel'));
assert.ok(!R.tokens('2× USB-Kabel Typ C für Handy, 100 Stück').includes('100'));
assert.ok(!R.tokens('Amazon Set für Dich').includes('amazon'));

// Lernen: Wörter → Konto, hits steigen bei Wiederholung
let rules = [];
const apply = rows => rows.forEach(r => { const i = rules.findIndex(x => x.keyword === r.keyword && x.account_id === r.account_id); if (i >= 0) rules[i] = r; else rules.push(r); });
apply(R.learn('Shop A: USB-Kabel Ladegerät', '4350', rules));
apply(R.learn('Ladegerät Samsung', '4350', rules));
assert.strictEqual(rules.find(r => r.keyword === 'ladegerät').hits, 2);

// Vorschlag
assert.strictEqual(R.suggest('Neues Ladegerät 65W', rules).account_id, '4350');
assert.strictEqual(R.suggest('Kochbuch Italien', rules), null);

// Gleichstand → kein Vorschlag; mehr Treffer gewinnen
apply(R.learn('Kabel Gartenlampe', '4500', rules));
assert.strictEqual(R.suggest('Kabel', rules), null);                 // 4350: 1, 4500: 1
assert.strictEqual(R.suggest('USB-Kabel Ladegerät', rules).account_id, '4350');

// Manuelle Regel: Teilstring, überstimmt Gelerntes, wird beim Lernen nicht überschrieben
rules.push({ keyword: 'kabel', account_id: '4600', hits: 1, source: 'manual' });
assert.strictEqual(R.suggest('USB-Kabel Ladegerät', rules).account_id, '4600');
assert.deepStrictEqual(R.learn('Kabel', '4600', rules), []);
assert.strictEqual(R.suggest('Kochbuch', [{ keyword: 'koch', account_id: '4100', hits: 1, source: 'manual' }]).account_id, '4100');
assert.deepStrictEqual(R.learn('Kabel', '', rules), []);

// Generische Regel mit manual_cost_object
const coRules = [
  { keyword: 'db vertrieb gmbh', account_id: '4420', hits: 1, source: 'manual', manual_cost_object: true },
  { keyword: 'bahn', account_id: '4420', hits: 1, source: 'manual', manual_cost_object: false }
];
assert.deepStrictEqual(R.suggest('DB Vertrieb GmbH Ticket', coRules), {
  account_id: '4420',
  keywords: ['db vertrieb gmbh'],
  manual_cost_object: true
});
assert.strictEqual(R.suggest('REWE Markt', coRules), null);

console.log('rules: alle Tests ok');
