// Ausführen: node test/report.test.js  (synthetische Beispieldaten)
const assert = require('assert');
const R = require('../report.js');

const accounts = [
  { id: '1010', name: 'DKB Giro', account_class: 'asset' },
  { id: '1110', name: 'TR Verrechnung', account_class: 'asset' },
  { id: '1900', name: 'Verrechnung Ember', account_class: 'asset' },
  { id: '2110', name: 'DKB Visa', account_class: 'liability' },
  { id: '3000', name: 'Gehalt', account_class: 'income' },
  { id: '4100', name: 'Lebensmittel', account_class: 'expense' },
  { id: '4300', name: 'Wohnen & Nebenkosten', account_class: 'expense' },
  { id: '4310', name: 'Miete', account_class: 'expense', parent_id: '4300' },
  { id: '4600', name: 'Persönliches & Familie', account_class: 'expense' },
  { id: '4650', name: 'Spenden', account_class: 'expense', parent_id: '4600' },
  { id: '4990', name: 'Klärung', account_class: 'expense' }
];
const doc = (date, merchant, items, status = 'cleared') => ({ posting_date: date, status, fin_merchants: merchant ? { name: merchant } : null, fin_document_items: items.map(([a, m]) => ({ account_id: a, amount: m })) });

const docs = [
  doc('2026-10-01', 'Arbeitgeber', [['1010', 3000], ['3000', -3000]]),
  doc('2026-10-02', 'Vermieter', [['4310', 1000], ['1010', -1000]]),
  doc('2026-10-05', 'REWE', [['4100', 50], ['1010', -50]]),
  doc('2026-11-01', 'Arbeitgeber', [['1010', 3000], ['3000', -3000]]),
  doc('2026-11-03', 'REWE', [['4100', 80], ['2110', -80]]),
  doc('2026-11-04', 'Unbekannt', [['4990', 20], ['1010', -20]], 'open'),
  doc('2026-11-05', 'REWE', [['4100', 999], ['1010', -999]], 'reversed'),     // storniert: zählt nie
  doc('2026-11-06', null, [['1110', 500], ['1010', -500]]),                    // Umbuchung: weder Einnahme noch Ausgabe
  doc('2026-11-08', 'Sparplan', [['4650', 200], ['1010', -200]]),
  doc('2026-11-09', 'Vermieter', [['4310', 1000], ['1010', -1000]]),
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
assert.deepStrictEqual(s.byCategory.map(c => [c.id, c.amount]), [['4310', 1000], ['4650', 200], ['4100', 70], ['4990', 20]]);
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
const nwTotal = R.netWorth(docs, accounts, [
  { purchasePrice: 5000, valuationModel: 'MANUAL_CONSTANT', manualCurrentValue: 4500 }
]);
assert.strictEqual(nwTotal.liquidNet, nw.net);
assert.strictEqual(nwTotal.realAssets, 4500);
assert.strictEqual(nwTotal.totalNet, nw.net + 4500);
assert.deepStrictEqual(R.openClearing(docs), { count: 1, sum: 20 });

// Matrix & CSV
const mx = R.monthMatrix(docs, accounts, R.periodRange('quarter', '2026-11'));
assert.deepStrictEqual(mx.months, ['2026-10', '2026-11', '2026-12']);
assert.strictEqual(mx.rows[0].id, '3000');       // Erträge zuerst
assert.deepStrictEqual(mx.rows.map(r => r.id), ['3000', '4310', '4100', '4650', '4990']); // dann nach DB-Stufe, Klärung zuletzt
const csv = R.monthMatrixCsv(mx);
assert.ok(csv.startsWith('﻿Konto;Bezeichnung;Art;DB-Stufe;2026-10'));
assert.ok(csv.includes('Saldo'));
assert.ok(csv.includes('Summe DB I – Fixe Lebenshaltung'));
assert.ok(csv.includes('4310;Miete;Aufwand;DB I;'));
assert.ok(R.toCsv([['=1+1', 'a;b', 'x"y']]).includes("'=1+1;\"a;b\";\"x\"\"y\""));
assert.ok(R.documentsCsv(docs, accounts, nov).split('\r\n').length === 1 + 7); // ohne Storno

// Klassifizierung ohne account_class
assert.strictEqual(R.classify({ id: '4350' }), 'expense');
assert.strictEqual(R.classify({ id: '3000' }), 'income');
assert.strictEqual(R.classify({ id: '2110' }), 'liability');

// Sammelkonten dynamisch aus parent_id ableiten (Blattkonto-Prinzip)
const sumIds = R.summaryAccountIds(accounts);
assert.deepStrictEqual([...sumIds].sort(), ['4300', '4600']);
assert.ok(!sumIds.has('3000'));
assert.ok(!sumIds.has('4100'));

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

// CO: Verteilung & Soll/Ist je Kontierungsobjekt
assert.deepStrictEqual(R.spreadAmount(100, 3), [33.34, 33.33, 33.33]);
assert.deepStrictEqual(R.spreadAmount(-10, 4), [-2.5, -2.5, -2.5, -2.5]);
assert.strictEqual(R.spreadAmount(1200, 12).reduce((a, b) => a + b, 0), 1200);
const objs = [
  { id: 'k1', code: 'KST-WOHNEN', name: 'Wohnen', type: 'COST_CENTER', status: 'ACTIVE', monthly_budget: 500 },
  { id: 'o1', code: 'IO-REISE', name: 'Reise', type: 'INTERNAL_ORDER', status: 'ACTIVE', total_budget: 1000 },
  { id: 'o2', code: 'IO-ALT', name: 'Alt', type: 'INTERNAL_ORDER', status: 'CLOSED', total_budget: 100 }
];
const co = (date, merchant, items) => ({ posting_date: date, status: 'cleared', fin_merchants: { name: merchant }, fin_document_items: items.map(([a, m, c, n]) => ({ account_id: a, amount: m, cost_object_id: c || null, accrual_months: n || 1 })) });
const codocs = [
  co('2026-11-01', 'Vermieter', [['4310', 400, 'k1'], ['1010', -400]]),
  co('2026-11-10', 'Versicherung', [['4710', 600, 'k1', 12], ['1010', -600]]),          // 50 €/Monat ab November
  co('2026-12-05', 'Hotel', [['4500', 900, 'o1'], ['1010', -900]]),
  co('2026-11-20', 'REWE', [['4100', 30], ['1010', -30]]),                               // ohne Kontierung
  { ...co('2026-11-21', 'Storno', [['4310', 999, 'k1'], ['1010', -999]]), status: 'reversed' }
];
const accts2 = accounts.concat([{ id: '4500', name: 'Freizeit', account_class: 'expense' }, { id: '4710', name: 'Versicherungen', account_class: 'expense' }]);
const rep1 = R.costObjectReport(codocs, accts2, objs, R.periodRange('month', '2026-11'));
const kst = rep1.rows.find(r => r.code === 'KST-WOHNEN');
assert.strictEqual(kst.ist, 450);        // 400 Miete + 50 Versicherungsanteil, Storno ignoriert
assert.strictEqual(kst.budget, 500);
assert.strictEqual(kst.diff, 50);
assert.strictEqual(rep1.rows.find(r => r.code === 'IO-REISE').ist, 900); // Innenauftrag: Gesamt-Ist, auch außerhalb des Zeitraums
assert.strictEqual(rep1.rows.find(r => r.code === 'IO-REISE').istPeriod, 0);
assert.strictEqual(rep1.rows.find(r => r.code === 'IO-REISE').diff, 100);
assert.ok(!rep1.rows.some(r => r.code === 'IO-ALT'));                     // geschlossen ohne Buchung: ausgeblendet
assert.strictEqual(rep1.uncoded, 30);
const q = R.costObjectReport(codocs, accts2, objs, R.periodRange('quarter', '2026-11'));
assert.strictEqual(q.rows.find(r => r.code === 'KST-WOHNEN').budget, 1500); // 3 Monate
assert.strictEqual(q.rows.find(r => r.code === 'KST-WOHNEN').ist, 400 + 2 * 50); // Versicherung nur Nov+Dez im Quartal

// Drilldown: Innenauftrag fließt in die übergeordnete Kostenstelle
const objs2 = [
  { id: 'r1', code: '5000-REISEN', name: 'Reisen', type: 'COST_CENTER', status: 'ACTIVE', monthly_budget: 200 },
  { id: 'r2', code: 'IO-ARG', name: 'Argentinien', type: 'INTERNAL_ORDER', status: 'ACTIVE', total_budget: 3000, parent_cost_object_id: 'r1' }
];
const rdocs = [
  co('2026-11-03', 'Kiosk', [['4500', 20, 'r1'], ['1010', -20]]),
  co('2026-11-05', 'Flug', [['4500', 600, 'r2'], ['1010', -600]]),
  co('2026-12-05', 'Hotel', [['4500', 900, 'r2'], ['1010', -900]])
];
const rr = R.costObjectReport(rdocs, accts2, objs2, R.periodRange('month', '2026-11'));
const rk = rr.rows.find(r => r.code === '5000-REISEN'), ri = rr.rows.find(r => r.code === 'IO-ARG');
assert.strictEqual(rk.ownPeriod, 20);
assert.strictEqual(rk.childPeriod, 600);
assert.strictEqual(rk.ist, 620);                  // direkt + Innenauftrag, nicht doppelt
assert.strictEqual(rk.byMonth['2026-11'], 620);
assert.strictEqual(rk.children.length, 1);
assert.strictEqual(rk.children[0].ist, 1500);     // Gesamtsumme je Innenauftrag
assert.deepStrictEqual(rk.children[0].accounts, [{ id: '4500', name: 'Freizeit', ist: 1500 }]); // Kostenarten
assert.deepStrictEqual(ri.accounts.map(x => x.id), ['4500']);
assert.strictEqual(ri.ist, 1500);                 // Innenauftrag: Gesamt-Ist
assert.strictEqual(ri.istPeriod, 600);

// Jahresbudget: Kalenderjahr-Ist (inkl. Innenaufträge) gegen volles Jahresbudget
const objs3 = [{ ...objs2[0], monthly_budget: null, annual_budget: 2400 }, objs2[1]];
const ra = R.costObjectReport(rdocs, accts2, objs3, R.periodRange('month', '2026-11')).rows.find(r => r.code === '5000-REISEN');
assert.strictEqual(ra.annual, true);
assert.strictEqual(ra.budget, 2400);
assert.strictEqual(ra.ist, 620);                  // bis Nov: 20 + 600, Hotel im Dez noch nicht
assert.strictEqual(ra.diff, 1780);
const rb = R.costObjectReport(rdocs, accts2, objs3, R.periodRange('month', '2026-12')).rows.find(r => r.code === '5000-REISEN');
assert.strictEqual(rb.ist, 1520);                 // + Hotel 900
assert.strictEqual(rb.istPeriod, 900);

// Import-Vollständigkeit (Jahre, Monate, Konten)
const covEmpty = R.importCoverage([], ['1010']);
assert.deepStrictEqual(covEmpty, { years: [], months: {}, accountTotals: {}, totalDocs: 0 });

const covDocs = [
  { posting_date: '2026-03-10', status: 'cleared', source: 'bank_import', fin_document_items: [{ account_id: '1010' }, { account_id: '4310' }] },
  { posting_date: '2026-03-15', status: 'open', source: 'bank_import', fin_document_items: [{ account_id: '2110' }, { account_id: '4990' }] },
  { posting_date: '2026-03-20', status: 'reversed', source: 'bank_import', fin_document_items: [{ account_id: '1010' }] }, // storniert -> ignoriert
  { posting_date: '2026-01-05', status: 'cleared', source: 'ember_receipt', fin_document_items: [{ account_id: '1900' }] }, // kein Bankimport -> ignoriert
  { posting_date: '2024-12-01', status: 'cleared', source: 'bank_import', fin_document_items: [{ account_id: '1010' }, { account_id: '1010' }] }, // gleiches Konto 2x -> 1x gezählt
];
const cov = R.importCoverage(covDocs, ['1010', '2110']);
assert.deepStrictEqual(cov.years, ['2026', '2025', '2024']); // fehlendes Zwischenjahr 2025 sichtbar
assert.strictEqual(cov.totalDocs, 3);
assert.deepStrictEqual(cov.months['2026-03'], { total: 2, byAccount: { '1010': 1, '2110': 1 } });
assert.strictEqual(cov.months['2026-01'], undefined);
assert.deepStrictEqual(cov.months['2024-12'], { total: 1, byAccount: { '1010': 1 } });
assert.deepStrictEqual(cov.accountTotals, { '1010': 2, '2110': 1 });

// Innenaufträge: Monats-/Jahresbezug & Nähe zum Buchungsdatum
assert.strictEqual(R.formatOrderPeriod({ period_year: 2026, period_month: 12 }), 'Dez 2026');
assert.strictEqual(R.formatOrderPeriod({ period_year: 2026, period_month: 12 }, { numeric: true }), '12/2026');
assert.strictEqual(R.formatOrderPeriod({ period_year: 2027, period_month: null }), '2027');
assert.strictEqual(R.formatOrderPeriod({}), '');

const periodCos = [
  { id: 'cc1', code: '5000-REISEN', name: 'Reisen', type: 'COST_CENTER', status: 'ACTIVE' },
  { id: 'cc2', code: '4000-HOBBYS', name: 'Hobbys', type: 'COST_CENTER', status: 'ACTIVE' },
  { id: 'io_far', code: '10001', name: 'Sommerurlaub', type: 'INTERNAL_ORDER', status: 'ACTIVE', parent_cost_object_id: 'cc1', period_year: 2026, period_month: 7 },
  { id: 'io_prev', code: '10002', name: 'November-Trip', type: 'INTERNAL_ORDER', status: 'ACTIVE', parent_cost_object_id: 'cc1', period_year: 2026, period_month: 11 },
  { id: 'io_exact', code: '10003', name: 'Weihnachtsreise', type: 'INTERNAL_ORDER', status: 'ACTIVE', parent_cost_object_id: 'cc1', period_year: 2026, period_month: 12 },
  { id: 'io_next', code: '10004', name: 'Neujahr', type: 'INTERNAL_ORDER', status: 'PLANNED', parent_cost_object_id: 'cc2', period_year: 2027, period_month: 1 },
  { id: 'io_closed', code: '10005', name: 'Alt', type: 'INTERNAL_ORDER', status: 'CLOSED', parent_cost_object_id: 'cc1', period_year: 2026, period_month: 12 },
  { id: 'io_none', code: '10006', name: 'Ohne Monat', type: 'INTERNAL_ORDER', status: 'ACTIVE', parent_cost_object_id: 'cc1' },
];

assert.strictEqual(R.orderDateDistance(periodCos[4], '2026-12-06').exact, true);
assert.strictEqual(R.orderDateDistance(periodCos[3], '2026-12-06').absMonths, 1);
assert.strictEqual(R.orderDateDistance(periodCos[5], '2026-12-06').near, true);
assert.strictEqual(R.orderDateDistance(periodCos[2], '2026-12-06').near, false);
assert.strictEqual(R.orderDateDistance(periodCos[7], '2026-12-06').hasDate, false);

const opts = R.buildInternalOrderOptions(periodCos, { refDate: '2026-12-06' });
assert.strictEqual(opts[0].value, '');
assert.strictEqual(opts[1].value, 'io_exact'); // exakter Monat zuerst
assert.strictEqual(opts[1].group, 'In der Nähe (12/2026)');
assert.ok(opts[1].sub.includes('Passender Monat'));
assert.deepStrictEqual(opts[1].facets, {
  month: { value: '2026-12', label: 'Dez 2026' },
  cc: { value: 'cc1', label: '5000-REISEN · Reisen' },
  year: { value: '2026', label: '2026' },
  status: { value: 'ACTIVE', label: 'Aktiv' }
});
assert.ok(opts.slice(1, 4).every(o => o.group === 'In der Nähe (12/2026)'));
assert.strictEqual(opts[4].value, 'io_far');
assert.strictEqual(opts[4].group, 'Weitere Aufträge');
assert.strictEqual(opts[5].value, 'io_none');
assert.strictEqual(opts[5].group, 'Ohne Monatsbezug');
assert.deepStrictEqual(opts[5].facets.month, { value: '__none__', label: 'Ohne Monatsbezug' });
assert.ok(!opts.some(o => o.value === 'io_closed')); // abgeschlossener Auftrag standardmäßig ausgeblendet

// Option includeAllCc & includeClosed: vollständige Sichtbarkeit (geschlossene Aufträge disabled, außer selectedId)
const optsAllCc = R.buildInternalOrderOptions(periodCos, { refDate: '2026-12-06', parentCcId: 'cc1', includeAllCc: true, includeClosed: true });
assert.ok(optsAllCc.some(o => o.value === 'io_next'), 'Auftrag anderer Kostenstelle enthalten');
const closedOpt = optsAllCc.find(o => o.value === 'io_closed');
assert.ok(closedOpt && closedOpt.disabled === true, 'Abgeschlossener Auftrag ist sichtbar aber disabled');
const closedSelectedOpt = R.buildInternalOrderOptions(periodCos, { refDate: '2026-12-06', selectedId: 'io_closed', includeAllCc: true, includeClosed: true }).find(o => o.value === 'io_closed');
assert.ok(closedSelectedOpt && !closedSelectedOpt.disabled, 'Bereits gewählter abgeschlossener Auftrag bleibt aktiv');

const nearby = R.suggestNearbyInternalOrders(periodCos, { refDate: '2026-12-06', parentCcId: 'cc1', limit: 3 });
assert.deepStrictEqual(nearby.map(o => o.id), ['io_exact', 'io_prev']);

const recent = R.suggestRecentInternalOrders(
  periodCos,
  ['io_closed', 'io_exact', 'io_far', 'io_none', 'cc1', 'missing'],
  { parentCcId: 'cc1', excludeIds: ['io_exact'], limit: 3 }
);
assert.deepStrictEqual(recent.map(o => o.id), ['io_far', 'io_none']);

// Massenabschluss: Monats-/Jahresselektion & Vorschläge
const bulkCos = [
  ...periodCos,
  { id: 'io_2025', code: '10007', name: 'Altjahr', type: 'INTERNAL_ORDER', status: 'ACTIVE', parent_cost_object_id: 'cc1', period_year: 2025 },
  { id: 'io_expired', code: '10008', name: 'Kurzprojekt', type: 'INTERNAL_ORDER', status: 'ACTIVE', parent_cost_object_id: 'cc1', valid_from: '2026-10-01', valid_to: '2026-11-15' }
];
assert.deepStrictEqual(R.orderPeriodYM(bulkCos.find(c => c.id === 'io_expired')), { year: 2026, month: 11, source: 'valid' });
assert.deepStrictEqual(R.orderPeriodYM(bulkCos.find(c => c.id === 'io_2025')), { year: 2025, month: null, source: 'period' });

const novMatches = R.filterOrdersForBulkClose(bulkCos, { year: '2026', month: '11', refDate: '2026-12-06' });
assert.deepStrictEqual(novMatches.map(o => o.id), ['io_prev', 'io_expired']);

const beforeMatches = R.filterOrdersForBulkClose(bulkCos, { mode: 'before', refDate: '2026-12-06' });
assert.deepStrictEqual(beforeMatches.map(o => o.id), ['io_prev', 'io_expired', 'io_far', 'io_2025']);

const noMonthMatches = R.filterOrdersForBulkClose(bulkCos, { year: 'none', refDate: '2026-12-06' });
assert.deepStrictEqual(noMonthMatches.map(o => o.id), ['io_none']);

const bookedOnly = R.filterOrdersForBulkClose(bulkCos, { year: '2026', month: '11', refDate: '2026-12-06', onlyBooked: true, usageMap: new Map([['io_prev', 3]]) });
assert.deepStrictEqual(bookedOnly.map(o => o.id), ['io_prev']);

const bulkSugs = R.buildBulkCloseSuggestions(bulkCos, { refDate: '2026-12-06' });
assert.strictEqual(bulkSugs.find(s => s.id === 'before').count, 4);
assert.strictEqual(bulkSugs.find(s => s.id === 'prev_month').count, 2);
assert.strictEqual(bulkSugs.find(s => s.id === 'cur_month').count, 1);
assert.strictEqual(bulkSugs.find(s => s.id === 'prev_year').count, 1);
assert.strictEqual(bulkSugs.find(s => s.id === 'expired').count, 1);

// Gesamtreport nach Kostenarten inkl. Drilldown auf Kostenstellen & Innenaufträge
const ceDocs = [
  { id: 'ce1', posting_date: '2026-05-10', status: 'cleared', fin_document_items: [
    { account_id: '4510', amount: 120, cost_object_id: 'cc1', accrual_months: 1 },
    { account_id: '4510', amount: 80, cost_object_id: 'io1', accrual_months: 1 },
    { account_id: '4510', amount: 50, accrual_months: 1 }
  ] },
  { id: 'ce2', posting_date: '2026-05-15', status: 'reversed', fin_document_items: [
    { account_id: '4510', amount: 999, cost_object_id: 'cc1' }
  ] }
];
const ceCos = [
  { id: 'cc1', code: 'MOBIL', name: 'Mobilität', type: 'COST_CENTER' },
  { id: 'io1', code: '10001', name: 'Urlaub', type: 'INTERNAL_ORDER', parent_cost_object_id: 'cc1' }
];
const ceRep = R.costElementReport(ceDocs, [{ id: '4510', name: 'Reisekosten', account_class: 'expense' }], ceCos, { fromMonth: '2026-05', toMonth: '2026-05' });
assert.strictEqual(ceRep.total, 250);
assert.strictEqual(ceRep.rows.length, 1);
assert.strictEqual(ceRep.rows[0].coded, 200);
assert.strictEqual(ceRep.rows[0].uncoded, 50);
assert.deepStrictEqual(ceRep.rows[0].objects.map(o => [o.code, o.ist]), [['MOBIL', 120], ['10001', 80]]);

// Sachanlagen-Abstimmkonto (15xx): kein liquides Vermögen und keine Doppelzählung mit Nebenbuch (realAssets)
const faAccs = [
  { id: '1010', name: 'DKB Giro', account_class: 'asset' },
  { id: '1510', name: 'Fahrräder & Fahrzeuge', account_class: 'asset', parent_id: '1500' }
];
const faDocs = [
  doc('2026-01-01', null, [['1010', 5000], ['2000', -5000]]),
  doc('2026-02-01', 'Radladen', [['1510', 2000], ['1010', -2000]])
];
const faNw = R.netWorth(faDocs, faAccs, [{ purchasePrice: 2000, valuationModel: 'MANUAL_CONSTANT', manualCurrentValue: 1800 }]);
assert.strictEqual(faNw.liquidAssets, 3000);
assert.strictEqual(faNw.fixedAssets, 2000);
assert.strictEqual(faNw.liquidNet, 3000);
assert.strictEqual(faNw.realAssets, 1800);
assert.strictEqual(faNw.totalNet, 4800);

// GuV (incomeStatement): Erträge, Aufwendungen nach parent_id, Periodenergebnis & ungeklärt
const pnl = R.incomeStatement(docs, accounts, nov);
assert.strictEqual(pnl.incomeTotal, 3000);
assert.strictEqual(pnl.expenseTotal, 1290);
assert.strictEqual(pnl.netResult, 1710);
assert.strictEqual(pnl.unclear, 20);
assert.deepStrictEqual(pnl.expenseGroups.map(g => [g.id, g.amount]), [['4100', 70], ['4300', 1000], ['4600', 200], ['4990', 20]]);

// Bilanz (balanceSheet): Stichtagslogik, Eröffnungsbilanz 2000, Verbindlichkeiten, Vorjahres- vs. Jahresergebnis, diff === 0
const bsAccs = [
  ...accounts,
  { id: '2000', name: 'Eigenkapital / Eröffnungsbilanz', account_class: 'equity' },
  { id: '1510', name: 'Fahrräder & Fahrzeuge', account_class: 'asset', parent_id: '1500' }
];
const bsDocs = [
  doc('2025-12-31', null, [['1010', 1000], ['2000', -1000]]),                // Eröffnungsbestand
  doc('2025-12-31', 'Arbeitgeber', [['1010', 500], ['3000', -500]]),          // Vorjahres-Ertrag
  doc('2026-01-15', 'Radladen', [['1510', 400], ['1010', -400]]),             // Sachanlage
  doc('2026-02-01', 'REWE', [['4100', 80], ['2110', -80]]),                   // Kreditkarten-Verbindlichkeit
  doc('2026-03-01', 'Zukunft', [['4100', 999], ['1010', -999]])               // Nach Stichtag -> ignoriert
];
const bs = R.balanceSheet(bsDocs, bsAccs, '2026-02-28');
assert.strictEqual(bs.assetsTotal, 1500);                                     // 1010: 1100 + 1510: 400
assert.strictEqual(bs.liabilitiesTotal, 80);                                  // 2110: 80
assert.strictEqual(bs.equityBaseTotal, 1000);                                 // 2000: 1000
assert.strictEqual(bs.priorYearsResult, 500);                                 // 2025: +500
assert.strictEqual(bs.currentYearResult, -80);                                // 2026: -80
assert.strictEqual(bs.cumResult, 420);
assert.strictEqual(bs.equityTotal, 1420);
assert.strictEqual(bs.passivaTotal, 1500);
assert.strictEqual(bs.diff, 0);

// Bilanz mit Nebenbuch-Sachwerten: Bewertungsdifferenz hält Bilanz ausgeglichen
const bsReal = R.balanceSheet(bsDocs, bsAccs, '2026-02-28', 350);
assert.strictEqual(bsReal.assetsTotal, 1450);                                 // 1100 + 350
assert.strictEqual(bsReal.revaluationReserve, -50);                           // 350 - 400
assert.strictEqual(bsReal.passivaTotal, 1450);
assert.strictEqual(bsReal.diff, 0);

// Bilanz mit ARAP (1330) unter Sammelkonto 1300: Soll-Saldo, Summenbildung in 1300, diff === 0
const arapAccs = [
  ...bsAccs,
  { id: '1300', name: 'Forderungen & Pfandguthaben', account_class: 'asset' },
  { id: '1320', name: 'Pfandguthaben', account_class: 'asset', parent_id: '1300' },
  { id: '1330', name: 'Aktive Rechnungsabgrenzung (ARAP)', account_class: 'asset', parent_id: '1300' }
];
const arapSumIds = R.summaryAccountIds(arapAccs);
assert.strictEqual(arapSumIds.has('1300'), true);
assert.strictEqual(arapSumIds.has('1330'), false);
assert.strictEqual(R.classify(arapAccs.find(a => a.id === '1330')), 'asset');
const arapDocs = [
  ...bsDocs,
  doc('2026-02-10', 'Hotel Folgejahr', [['1330', 250], ['1010', -250]]),
  doc('2026-02-11', 'Pfand', [['1320', 25], ['1010', -25]])
];
const bsArap = R.balanceSheet(arapDocs, arapAccs, '2026-02-28');
const grp1300 = bsArap.assetGroups.find(g => g.id === '1300');
assert.ok(grp1300, 'Sammelkonto 1300 muss in assetGroups enthalten sein');
assert.strictEqual(grp1300.amount, 275);
assert.deepStrictEqual(grp1300.children.map(c => [c.id, c.amount]), [['1320', 25], ['1330', 250]]);
assert.strictEqual(bsArap.assetsTotal, 1500);
assert.strictEqual(bsArap.passivaTotal, 1500);
assert.strictEqual(bsArap.diff, 0);

// netWorthBreakdown: Single Source of Truth, Sammelkonten-Regel, Abstimm-Hinweise & Sachwerte-Überleitung
const nwbAccs = [
  { id: '1000', name: 'Bankkonten', account_class: 'asset' },
  { id: '1010', name: 'DKB Giro', account_class: 'asset', parent_id: '1000' },
  { id: '1020', name: 'Tagesgeld', account_class: 'asset', parent_id: '1000' },
  { id: '1100', name: 'Depots', account_class: 'asset' },
  { id: '1110', name: 'TR Depot', account_class: 'asset', parent_id: '1100' },
  { id: '1200', name: 'Bargeld', account_class: 'asset' },
  { id: '1300', name: 'Forderungen & Pfand', account_class: 'asset' },
  { id: '1320', name: 'Pfandguthaben', account_class: 'asset', parent_id: '1300' },
  { id: '1500', name: 'Sachanlagen', account_class: 'asset' },
  { id: '1510', name: 'Fahrrad', account_class: 'asset', parent_id: '1500' },
  { id: '1900', name: 'Ember Verrechnung', account_class: 'asset' },
  { id: '2000', name: 'Eigenkapital / Eröffnungsbilanz', account_class: 'equity' },
  { id: '2100', name: 'Verbindlichkeiten / KK', account_class: 'liability' },
  { id: '2110', name: 'DKB Visa', account_class: 'liability', parent_id: '2100' },
  { id: '4990', name: 'Klärung', account_class: 'expense' }
];
const nwbDocs = [
  doc('2026-01-01', null, [['1010', 2000], ['1020', 5000], ['1110', 10000], ['1200', 150], ['1320', 25], ['2000', -17175]]),
  doc('2026-01-05', 'Radladen', [['1510', 1200], ['1010', -1200]]),
  doc('2026-01-06', 'REWE', [['4990', 40], ['2110', -40]], 'open'),
  doc('2026-01-07', 'Ember Bon', [['1900', -15.5], ['4990', 15.5]], 'open'),
  doc('2026-01-08', 'Direkt', [['1000', 100], ['2000', -100]]) // Direktbuchung auf Sammelkonto
];
const nwbReal = [{ purchasePrice: 1200, valuationModel: 'MANUAL_CONSTANT', manualCurrentValue: 1000 }];
const nwbRefLiq = R.netWorth(nwbDocs, nwbAccs, nwbReal);
const nwbLiq = R.netWorthBreakdown(nwbDocs, nwbAccs, nwbReal, { includeRealAssets: false });
assert.strictEqual(nwbLiq.reconciliation.net, nwbRefLiq.liquidNet);
assert.strictEqual(nwbLiq.reconciliation.assetsTotal, nwbRefLiq.liquidAssets);
assert.strictEqual(nwbLiq.reconciliation.liabilities, nwbRefLiq.liabilities);
assert.strictEqual(nwbLiq.reconciliation.diff, 0);
assert.strictEqual(nwbLiq.assetGroups.find(g => g.id === '1000').amount, 5900); // 1010 (800) + 1020 (5000) + 1000 (100)
assert.strictEqual(nwbLiq.assetGroups.find(g => g.id === '1000').children.length, 3);
assert.ok(nwbLiq.warnings.some(w => w.code === 'direct_summary' && w.accountId === '1000'));
assert.ok(nwbLiq.warnings.some(w => w.code === 'clearing_1900'));
assert.ok(nwbLiq.warnings.some(w => w.code === 'clearing_4990'));

const nwbTot = R.netWorthBreakdown(nwbDocs, nwbAccs, nwbReal, { includeRealAssets: true });
assert.strictEqual(nwbTot.reconciliation.net, nwbRefLiq.totalNet);
assert.strictEqual(nwbTot.reconciliation.diff, 0);
assert.strictEqual(nwbTot.assetGroups.find(g => g.id === '1500').amount, 1000);
assert.strictEqual(nwbTot.assetGroups.find(g => g.id === '1500').valuationDiff, -200);
assert.ok(nwbTot.warnings.some(w => w.code === 'real_diff'));
assert.strictEqual(nwbTot.equityRows.length, 1);
assert.strictEqual(nwbTot.equityRows[0].id, '2000');

// Eigenkapital-Unterkonto (2010 unter 2000): Haben − Soll, getrennt von Verbindlichkeiten, vollständig außerhalb GuV / DB I–III
const eqAccs = [
  { id: '1010', name: 'DKB Giro', account_class: 'asset', parent_id: '1000' },
  { id: '2000', name: 'Eigenkapital / Eröffnungsbilanz', account_class: 'equity', parent_id: null },
  { id: '2010', name: 'Eigenkapital / Korrekturen', account_class: 'equity', parent_id: '2000' },
  { id: '2110', name: 'DKB Visa', account_class: 'liability', parent_id: '2100' },
  { id: '3000', name: 'Gehalt', account_class: 'income' },
  { id: '4100', name: 'Lebensmittel', account_class: 'expense' }
];
assert.strictEqual(R.classify(eqAccs[1]), 'equity');
assert.strictEqual(R.classify(eqAccs[2]), 'equity');
assert.strictEqual(R.classify(eqAccs[3]), 'liability');
const eqDocs = [
  doc('2026-01-01', 'Eröffnung', [['1010', 1000], ['2000', -1000]]),
  doc('2026-01-05', 'Kassensturz-Korrektur', [['1010', 50], ['2010', -50]]),
  doc('2026-01-10', 'REWE', [['4100', 80], ['2110', -80]])
];
const eqBs = R.balanceSheet(eqDocs, eqAccs, '2026-01-31');
assert.strictEqual(eqBs.diff, 0);
assert.strictEqual(eqBs.equityBaseTotal, 1050); // 2000 (1000) + 2010 (50), Haben − Soll
assert.strictEqual(eqBs.liabilitiesTotal, 80);   // 2110 nur Verbindlichkeit
assert.deepStrictEqual(eqBs.equityRows.map(r => [r.id, r.amount]), [['2000', 1000], ['2010', 50]]);
assert.deepStrictEqual(eqBs.liabilityRows.map(r => [r.id, r.amount]), [['2110', 80]]);
const eqNw = R.netWorth(eqDocs, eqAccs);
assert.strictEqual(eqNw.liabilities, -80);       // 2000 & 2010 zählen nicht als Verbindlichkeit
assert.strictEqual(eqNw.assets, 1050);
assert.strictEqual(eqNw.net, 970);
const eqSum = R.summarize(eqDocs, eqAccs, { from: '2026-01-01', to: '2026-01-31' });
assert.strictEqual(eqSum.income, 0);             // 2010 nicht in GuV
assert.strictEqual(eqSum.expense, 80);
assert.strictEqual(eqSum.cascade.rest, -80);
const eqNwb = R.netWorthBreakdown(eqDocs, eqAccs, null, { includeRealAssets: false });
assert.deepStrictEqual(eqNwb.equityRows.map(r => r.id), ['2000', '2010']);
assert.strictEqual(eqNwb.liabilityGroups.length, 1);

console.log('report: alle Tests ok');

// internalOrderAnalysis & lastBookingDate (kein Status-/is_active-Filter, ohne Doppelzaehlung)
{
  const ioAccs = [
    { id: '1010', name: 'Bank', account_class: 'asset' },
    { id: '4400', name: 'Mobilitaet', account_class: 'expense' },
    { id: '4420', name: 'Transport', account_class: 'expense', parent_id: '4400' },
    { id: '4430', name: 'Hotels', account_class: 'expense', parent_id: '4400' },
    { id: '4500', name: 'Freizeit', account_class: 'expense' },
    { id: '4510', name: 'Essen', account_class: 'expense', parent_id: '4500' }
  ];
  const ioObjs = [
    { id: 'cc1', code: '5000', name: 'Reisen', type: 'COST_CENTER', status: 'ACTIVE' },
    { id: 'ia1', code: '10001', name: 'Japan 2025', type: 'INTERNAL_ORDER', status: 'CLOSED', parent_cost_object_id: 'cc1' },
    { id: 'ia2', code: '10002', name: 'Wochenende 2026', type: 'INTERNAL_ORDER', status: 'ACTIVE', parent_cost_object_id: 'cc1' },
    { id: 'ia3', code: '10003', name: 'Alpine Trip', type: 'INTERNAL_ORDER', status: 'ACTIVE', parent_cost_object_id: 'cc1' }
  ];
  const ioDocs = [
    { id: 'd1', posting_date: '2025-10-10', status: 'cleared', fin_merchants: { name: 'ANA' }, fin_document_items: [{ account_id: '4420', amount: 900, cost_object_id: 'ia1' }, { account_id: '1010', amount: -900 }] },
    { id: 'd2', posting_date: '2025-10-12', status: 'cleared', fin_merchants: { name: 'Hotel Tokyo' }, fin_document_items: [{ account_id: '4430', amount: 600, cost_object_id: 'ia1' }, { account_id: '1010', amount: -600 }] },
    { id: 'd3', posting_date: '2026-12-20', status: 'cleared', fin_merchants: { name: 'Cafe' }, fin_document_items: [{ account_id: '4510', amount: 45, cost_object_id: 'ia2' }, { account_id: '1010', amount: -45 }] },
    { id: 'd4', posting_date: '2026-08-05', status: 'cleared', fin_merchants: { name: 'Bergbahn' }, fin_document_items: [{ account_id: '4420', amount: 120, cost_object_id: 'ia3' }, { account_id: '1010', amount: -120 }] },
    { id: 'd5', posting_date: '2026-08-06', status: 'reversed', fin_merchants: { name: 'Storno' }, fin_document_items: [{ account_id: '4420', amount: 500, cost_object_id: 'ia3' }, { account_id: '1010', amount: -500 }] },
    // Sammelkonto 4400 darf nicht doppelt zaehlen
    { id: 'd6', posting_date: '2026-08-07', status: 'cleared', fin_merchants: { name: 'Summe' }, fin_document_items: [{ account_id: '4400', amount: 999, cost_object_id: 'ia3' }, { account_id: '1010', amount: -999 }] }
  ];

  // costObjectReport liefert lastBookingDate
  const cor = R.costObjectReport(ioDocs, ioAccs, ioObjs, R.periodRange('year', '2026-12'));
  assert.strictEqual(cor.rows.find(r => r.id === 'ia1').lastBookingDate, '2025-10-12');
  assert.strictEqual(cor.rows.find(r => r.id === 'ia2').lastBookingDate, '2026-12-20');

  // Default: Betrag absteigend, CLOSED ia1 bleibt enthalten
  const aDesc = R.internalOrderAnalysis(ioDocs, ioAccs, ioObjs, {});
  assert.deepStrictEqual(aDesc.rows.map(r => r.id), ['ia1', 'ia3', 'ia2']);
  assert.strictEqual(aDesc.rows[0].totalAmount, 1500);
  assert.strictEqual(aDesc.rows[1].totalAmount, 120); // Storno & Sammelkonto 4400 ignoriert
  assert.strictEqual(aDesc.maxAmount, 1500);
  assert.deepStrictEqual(aDesc.years, ['2026', '2025']);

  // Recent sort: ia2 (2026-12-20) zuerst
  const aRec = R.internalOrderAnalysis(ioDocs, ioAccs, ioObjs, { sort: 'recent' });
  assert.deepStrictEqual(aRec.rows.map(r => r.id), ['ia2', 'ia3', 'ia1']);

  // Year filter aktualisiert maxAmount dynamisch
  const a2026 = R.internalOrderAnalysis(ioDocs, ioAccs, ioObjs, { year: '2026' });
  assert.deepStrictEqual(a2026.rows.map(r => r.id), ['ia3', 'ia2']);
  assert.strictEqual(a2026.maxAmount, 120);

  // Search filter
  const aSearch = R.internalOrderAnalysis(ioDocs, ioAccs, ioObjs, { search: 'japan' });
  assert.deepStrictEqual(aSearch.rows.map(r => r.id), ['ia1']);
  assert.strictEqual(aSearch.rows[0].byParentAccount[0].id, '4400');
  assert.strictEqual(aSearch.rows[0].byParentAccount[0].children.length, 2);
  console.log('internalOrderAnalysis tests OK');
}

// normalizeMerchantName & PayPal-Aggregation in byMerchant
{
  assert.strictEqual(R.normalizeMerchantName('PayPal (Europe) S.a r.l. et Cie, S.C.A.'), 'PayPal (Europe)');
  assert.strictEqual(R.normalizeMerchantName('PayPal Europe S.a.r.l. et Cie S.C.A'), 'PayPal (Europe)');
  assert.strictEqual(R.normalizeMerchantName('PAYPAL (EUROPE) S.À R.L. ET CIE, S.C.A.'), 'PayPal (Europe)');
  assert.strictEqual(R.normalizeMerchantName('EDEKA'), 'EDEKA');
  assert.strictEqual(R.normalizeMerchantName(''), '(ohne Händler)');

  const ppAccs = [
    { id: '1010', name: 'Giro', account_class: 'asset' },
    { id: '4100', name: 'Lebensmittel', account_class: 'expense' }
  ];
  const ppDocs = [
    doc('2026-12-05', 'PayPal (Europe) S.a r.l. et Cie, S.C.A.', [['4100', 40], ['1010', -40]]),
    doc('2026-12-10', 'PayPal Europe S.a.r.l. et Cie S.C.A', [['4100', 60], ['1010', -60]]),
    doc('2026-12-12', 'EDEKA', [['4100', 25], ['1010', -25]])
  ];
  const ppSum = R.summarize(ppDocs, ppAccs, R.periodRange('month', '2026-12'));
  assert.strictEqual(ppSum.byMerchant.length, 2, 'PayPal-Varianten muessen zu einem Eintrag aggregiert werden');
  assert.strictEqual(ppSum.byMerchant[0].name, 'PayPal (Europe)');
  assert.strictEqual(ppSum.byMerchant[0].amount, 100);
  assert.strictEqual(ppSum.byMerchant[0].count, 2);
  console.log('normalizeMerchantName tests OK');
}
