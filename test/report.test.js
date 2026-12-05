// Ausführen: node test/report.test.js  (synthetische Beispieldaten)
const assert = require('assert');
const R = require('../report.js');

const accounts = [
  { id: '1010', name: 'DKB Giro', account_class: 'asset' },
  { id: '1110', name: 'TR Verrechnung', account_class: 'asset' },
  { id: '1900', name: 'Verrechnung Ember', account_class: 'asset' },
  { id: '2110', name: 'DKB Visa', account_class: 'liability' },
  { id: '3010', name: 'Gehalt', account_class: 'income' },
  { id: '4010', name: 'DB I – Fixe Lebenshaltung', account_class: 'expense' },
  { id: '4020', name: 'DB II – Variable Ausgaben', account_class: 'expense' },
  { id: '4030', name: 'DB III – Sparen & Spenden', account_class: 'expense' },
  { id: '4100', name: 'Lebensmittel', account_class: 'expense', parent_id: '4020' },
  { id: '4200', name: 'Miete', account_class: 'expense', parent_id: '4010' },
  { id: '4300', name: 'Sparen', account_class: 'expense', parent_id: '4030' },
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
  doc('2026-11-08', 'Sparplan', [['4300', 200], ['1010', -200]]),
  doc('2026-11-09', 'Vermieter', [['4200', 1000], ['1010', -1000]]),
  doc('2026-11-07', 'Händler X', [['4100', -10], ['1010', 10]])                // Erstattung mindert Ausgaben
];

const nov = R.periodRange('month', '2026-11');
const s = R.summarize(docs, accounts, nov);
assert.strictEqual(s.income, 3000);
assert.strictEqual(s.expense, 1290);            // 80 + 20 - 10 + 200 + 1000
assert.strictEqual(s.unclear, 20);
assert.strictEqual(s.unclearCount, 1);
assert.strictEqual(s.net, 1710);
assert.ok(Math.abs(s.savingsRate - 0.57) < 1e-9);
assert.deepStrictEqual(s.byCategory.map(c => [c.id, c.amount]), [['4200', 1000], ['4300', 200], ['4100', 70], ['4990', 20]]);
// DB-Kaskade: Einnahmen 3000 − DB I 1000 = 2000 − DB II 70 = 1930 − (DB III 200 + ohne Stufe 20) = 1710
assert.deepStrictEqual(s.db, { 0: 20, 1: 1000, 2: 70, 3: 200 });
assert.deepStrictEqual(s.cascade, { db1: 2000, db2: 1930, rest: 1710 });
assert.deepStrictEqual(s.byCategory.map(c => c.db), [1, 3, 2, 0]);
assert.strictEqual(R.dbLevel(R.accountMap(accounts), '4100'), 2);
assert.strictEqual(R.dbLevel(R.accountMap(accounts), '4990'), 0);
assert.strictEqual(s.byMerchant[0].name, 'Vermieter');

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
assert.deepStrictEqual(oct.cascade, { db1: 2000, db2: 1950, rest: 1950 });

// Monatsreihe lückenlos über den Jahreswechsel
const ser = R.monthlySeries(docs, accounts, '2026-09', '2026-12');
assert.deepStrictEqual(ser.map(r => r.month), ['2026-09', '2026-10', '2026-11', '2026-12']);
assert.strictEqual(ser[0].expense, 0);
assert.strictEqual(ser[1].net, 1950);

// Salden, Nettovermögen (1010 = 3000-1000-50+3000-20+... ohne Storno), Klärung
const bal = R.balances(docs);
assert.strictEqual(bal.get('1010'), 3000 - 1000 - 50 + 3000 - 20 - 500 + 10 - 200 - 1000);
assert.strictEqual(bal.get('2110'), -80);
const nw = R.netWorth(docs, accounts);
assert.strictEqual(nw.net, nw.assets + nw.liabilities);
assert.strictEqual(nw.liabilities, -80);
assert.deepStrictEqual(R.openClearing(docs), { count: 1, sum: 20 });

// Matrix & CSV
const mx = R.monthMatrix(docs, accounts, R.periodRange('quarter', '2026-11'));
assert.deepStrictEqual(mx.months, ['2026-10', '2026-11', '2026-12']);
assert.strictEqual(mx.rows[0].id, '3010');       // Erträge zuerst
assert.deepStrictEqual(mx.rows.map(r => r.id), ['3010', '4200', '4100', '4300', '4990']); // dann nach DB-Stufe, Klärung zuletzt
const csv = R.monthMatrixCsv(mx);
assert.ok(csv.startsWith('﻿Konto;Bezeichnung;Art;DB-Stufe;2026-10'));
assert.ok(csv.includes('Saldo'));
assert.ok(csv.includes('Summe DB I – Fixe Lebenshaltung'));
assert.ok(csv.includes('4200;Miete;Aufwand;DB I;'));
assert.ok(R.toCsv([['=1+1', 'a;b', 'x"y']]).includes("'=1+1;\"a;b\";\"x\"\"y\""));
assert.ok(R.documentsCsv(docs, accounts, nov).split('\r\n').length === 1 + 7); // ohne Storno

// Klassifizierung ohne account_class
assert.strictEqual(R.classify({ id: '4350' }), 'expense');
assert.strictEqual(R.classify({ id: '3000' }), 'income');
assert.strictEqual(R.classify({ id: '2110' }), 'liability');

// Echter Kontenrahmen: Klasse 'revenue', Eigenkapital 2000 zählt nicht als Schuld
const real = [
  { id: '1010', name: 'DKB Giro', account_class: 'asset' }, { id: '2000', name: 'Eigenkapital / Eröffnungsbilanz', account_class: 'liability' },
  { id: '2100', name: 'Verbindlichkeiten / Kreditkarte', account_class: 'liability' }, { id: '3000', name: 'Gehalt & Berufseinkünfte', account_class: 'revenue' },
  { id: '4100', name: 'Lebensmittelaufwand', account_class: 'expense' }
];
assert.strictEqual(R.classify(real[1]), 'equity');
assert.strictEqual(R.classify(real[3]), 'income');
const open = [doc('2026-01-01', null, [['1010', 500], ['2000', -500]]), doc('2026-01-05', 'Gehalt', [['1010', 100], ['3000', -100]]), doc('2026-01-06', 'REWE', [['4100', 30], ['2100', -30]])];
assert.deepStrictEqual(R.netWorth(open, real), { assets: 600, liabilities: -30, net: 570 }); // Eröffnungsbuchung ergibt Vermögen 500, nicht 0
assert.strictEqual(R.summarize(open, real, R.periodRange('month', '2026-01')).income, 100);

console.log('report: alle Tests ok');
