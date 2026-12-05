// Ausführen: node test/report.test.js  (synthetische Beispieldaten)
const assert = require('assert');
const R = require('../report.js');

const accounts = [
  { id: '1010', name: 'DKB Giro', account_class: 'asset' },
  { id: '1110', name: 'TR Verrechnung', account_class: 'asset' },
  { id: '1900', name: 'Verrechnung Ember', account_class: 'asset' },
  { id: '2110', name: 'DKB Visa', account_class: 'liability' },
  { id: '3010', name: 'Gehalt', account_class: 'income' },
  { id: '4100', name: 'Lebensmittel', account_class: 'expense' },
  { id: '4200', name: 'Miete', account_class: 'expense' },
  { id: '4990', name: 'Klärung', account_class: 'expense' }
];
const doc = (date, merchant, items, status = 'cleared') => ({ posting_date: date, status, fin_merchants: merchant ? { name: merchant } : null, fin_document_items: items.map(([a, m]) => ({ account_id: a, amount: m })) });

const docs = [
  doc('2026-10-01', 'Arbeitgeber', [['1010', 3000], ['3010', -3000]]),
  doc('2026-10-02', 'Vermieter', [['4200', 1000], ['1010', -1000]]),
  doc('2026-10-05', 'REWE', [['4100', 50], ['1010', -50]]),
  doc('2026-11-01', 'Arbeitgeber', [['1010', 3000], ['3010', -3000]]),
  doc('2026-11-03', 'REWE', [['4100', 80], ['2110', -80]]),
  doc('2026-11-04', 'Unbekannt', [['4990', 20], ['1010', -20]], 'open'),
  doc('2026-11-05', 'REWE', [['4100', 999], ['1010', -999]], 'reversed'),     // storniert: zählt nie
  doc('2026-11-06', null, [['1110', 500], ['1010', -500]]),                    // Umbuchung: weder Einnahme noch Ausgabe
  doc('2026-11-07', 'Händler X', [['4100', -10], ['1010', 10]])                // Erstattung mindert Ausgaben
];

const nov = R.periodRange('month', '2026-11');
const s = R.summarize(docs, accounts, nov);
assert.strictEqual(s.income, 3000);
assert.strictEqual(s.expense, 90);              // 80 + 20 - 10
assert.strictEqual(s.unclear, 20);
assert.strictEqual(s.unclearCount, 1);
assert.strictEqual(s.net, 2910);
assert.ok(Math.abs(s.savingsRate - 0.97) < 1e-9);
assert.deepStrictEqual(s.byCategory.map(c => [c.id, c.amount]), [['4100', 70], ['4990', 20]]);
assert.strictEqual(s.byMerchant[0].name, 'REWE');

// Zeiträume
assert.strictEqual(R.periodRange('quarter', '2026-11').from, '2026-10-01');
assert.strictEqual(R.periodRange('quarter', '2026-11').to, '2026-12-31');
assert.strictEqual(R.periodRange('year', '2026-03').label, '2026');
assert.strictEqual(R.periodRange('month', '2024-02').to, '2024-02-29');
assert.strictEqual(R.previousRange(nov).from, '2026-10-01');
assert.strictEqual(R.previousRange(R.periodRange('quarter', '2026-11')).from, '2026-07-01');
assert.strictEqual(R.previousRange(R.periodRange('year', '2026-06')).from, '2025-01-01');
assert.strictEqual(R.previousRange(R.periodRange('last12', '2026-11')).to, '2025-11-30');
assert.strictEqual(R.previousRange(R.periodRange('all', '2026-11', '2026-01-01')), null);
assert.strictEqual(R.shiftAnchor('month', '2026-01', -1), '2025-12');
assert.strictEqual(R.shiftAnchor('quarter', '2026-11', 1), '2027-02');

// Vorperiode Oktober
const oct = R.summarize(docs, accounts, R.previousRange(nov));
assert.strictEqual(oct.expense, 1050);

// Monatsreihe lückenlos über den Jahreswechsel
const ser = R.monthlySeries(docs, accounts, '2026-09', '2026-12');
assert.deepStrictEqual(ser.map(r => r.month), ['2026-09', '2026-10', '2026-11', '2026-12']);
assert.strictEqual(ser[0].expense, 0);
assert.strictEqual(ser[1].net, 1950);

// Salden, Nettovermögen (1010 = 3000-1000-50+3000-20+... ohne Storno), Klärung
const bal = R.balances(docs);
assert.strictEqual(bal.get('1010'), 3000 - 1000 - 50 + 3000 - 20 - 500 + 10);
assert.strictEqual(bal.get('2110'), -80);
const nw = R.netWorth(docs, accounts);
assert.strictEqual(nw.net, nw.assets + nw.liabilities);
assert.strictEqual(nw.liabilities, -80);
assert.deepStrictEqual(R.openClearing(docs), { count: 1, sum: 20 });

// Matrix & CSV
const mx = R.monthMatrix(docs, accounts, R.periodRange('quarter', '2026-11'));
assert.deepStrictEqual(mx.months, ['2026-10', '2026-11', '2026-12']);
assert.strictEqual(mx.rows[0].id, '3010');       // Erträge zuerst
const csv = R.monthMatrixCsv(mx);
assert.ok(csv.startsWith('﻿Konto;Bezeichnung;Art;2026-10'));
assert.ok(csv.includes('Saldo'));
assert.ok(R.toCsv([['=1+1', 'a;b', 'x"y']]).includes("'=1+1;\"a;b\";\"x\"\"y\""));
assert.ok(R.documentsCsv(docs, accounts, nov).split('\r\n').length === 1 + 5); // ohne Storno

// Klassifizierung ohne account_class
assert.strictEqual(R.classify({ id: '4350' }), 'expense');
assert.strictEqual(R.classify({ id: '3000' }), 'income');
assert.strictEqual(R.classify({ id: '2110' }), 'liability');

console.log('report: alle Tests ok');
