'use strict';
const assert = require('assert');
const C = require('../closing.js');
const R = require('../report.js');
const P = require('../parse.js');

const accounts = [
  { id: '1000', name: 'Bank', account_class: 'asset', parent_id: null, is_active: true },
  { id: '1010', name: 'DKB Giro', account_class: 'asset', parent_id: '1000', is_active: true },
  { id: '1300', name: 'Forderungen', account_class: 'asset', parent_id: null, is_active: true },
  { id: '1330', name: 'ARAP', account_class: 'asset', parent_id: '1300', is_active: true },
  { id: '2000', name: 'Eigenkapital / Eröffnungsbilanz', account_class: 'equity', parent_id: null, is_active: true },
  { id: '2010', name: 'Ergebnisvortrag', account_class: 'equity', parent_id: '2000', is_active: true },
  { id: '2100', name: 'Verbindlichkeiten', account_class: 'liability', parent_id: null, is_active: true },
  { id: '2120', name: 'Sonstige Verbindlichkeiten', account_class: 'liability', parent_id: '2100', is_active: true },
  { id: '3000', name: 'Gehalt', account_class: 'income', parent_id: null, is_active: true },
  { id: '4100', name: 'Lebensmittel', account_class: 'expense', parent_id: null, is_active: true },
  { id: '4310', name: 'Miete', account_class: 'expense', parent_id: '4300', is_active: true },
  { id: '4300', name: 'Wohnen', account_class: 'expense', parent_id: null, is_active: true },
  { id: '4710', name: 'Versicherungen', account_class: 'expense', parent_id: '4700', is_active: true },
  { id: '4700', name: 'Versicherungen (Gruppe)', account_class: 'expense', parent_id: null, is_active: true }
];

const docs2025 = [
  {
    id: 'd1',
    posting_date: '2025-01-15',
    status: 'cleared',
    source: 'bank_import',
    fin_document_items: [
      { account_id: '1010', amount: 3000 },
      { account_id: '3000', amount: -3000 }
    ]
  },
  {
    id: 'd2',
    posting_date: '2025-06-01',
    status: 'cleared',
    source: 'bank_import',
    fin_document_items: [
      { account_id: '4310', amount: 1200 },
      { account_id: '1010', amount: -1200 }
    ]
  },
  {
    id: 'd3',
    posting_date: '2025-11-10',
    status: 'cleared',
    source: 'bank_import',
    fin_document_items: [
      { account_id: '4100', amount: 500 },
      { account_id: '1010', amount: -500 }
    ]
  },
  {
    id: 'd4',
    posting_date: '2025-12-01',
    status: 'cleared',
    source: 'manual',
    fin_merchants: { name: 'Allianz' },
    fin_document_items: [
      { account_id: '1330', amount: 240, description: 'KFZ-Versicherung 2026 vorausbezahlt' },
      { account_id: '1010', amount: -240 }
    ]
  }
];

// 1. resolveCarryforwardAccount never returns 2000
const target = C.resolveCarryforwardAccount(accounts);
assert.strictEqual(target.id, '2010', 'Expected 2010 Ergebnisvortrag');
assert.strictEqual(C.resolveCarryforwardAccount(accounts.filter(a => a.id !== '2010')), null, 'Must never fall back to 2000');

// 2. Sammelkonto protection
assert.throws(() => C.buildSaldovortragDocument({ docs: docs2025, accounts, year: 2025, carryforwardAccountId: '2000' }), /Sammelkonto/);
assert.throws(() => C.buildSaldovortragDocument({ docs: docs2025, accounts, year: 2025, carryforwardAccountId: '4300' }), /Sammelkonto/);

// 3. Build balanced SV document
const sv = C.buildSaldovortragDocument({ docs: docs2025, accounts, year: 2025 });
assert.strictEqual(sv.postingDate, '2025-12-31');
assert.strictEqual(sv.rawHash, 'sv:2025');
assert.strictEqual(sv.docType, 'SV');
assert.strictEqual(sv.pnl.incomeTotal, 3000);
assert.strictEqual(sv.pnl.expenseTotal, 1700);
assert.strictEqual(sv.pnl.netResult, 1300);
assert.strictEqual(sv.balanceDiff, 0, 'SV debit must equal credit');
assert.strictEqual(sv.debitTotal, 3000);
assert.strictEqual(sv.creditTotal, 3000);

const svLine2010 = sv.items.find(i => i.account_id === '2010');
assert.ok(svLine2010, 'SV must carry result to 2010');
assert.strictEqual(svLine2010.amount, -1300, 'Jahresüberschuss is Haben (-1300) on equity 2010');

// 4. After posting SV, raw GuV account balances at 2026-01-01 must be 0.00
const svDoc = {
  id: 'sv-doc-2025',
  posting_date: sv.postingDate,
  status: 'cleared',
  source: sv.source,
  raw_hash: sv.rawHash,
  doc_type: 'SV',
  fin_document_items: sv.items
};
const allDocs = [...docs2025, svDoc];

const bals = R.balances(allDocs);
assert.strictEqual(bals.get('3000') || 0, 0, '3000 must be 0 after SV');
assert.strictEqual(bals.get('4100') || 0, 0, '4100 must be 0 after SV');
assert.strictEqual(bals.get('4310') || 0, 0, '4310 must be 0 after SV');
assert.strictEqual(bals.get('2010'), -1300, '2010 must carry -1300 (Haben)');
assert.strictEqual(bals.get('1010'), 1060, 'Bank balance 1010 carried forward');
assert.strictEqual(bals.get('1330'), 240, 'ARAP 1330 carried forward');

// 5. Operative report.js functions ignore SV so 2025 history stays intact
const inc2025 = R.incomeStatement(allDocs, accounts, R.periodRange('year', '2025-12'));
assert.strictEqual(inc2025.incomeTotal, 3000, 'Operative 2025 income must ignore SV');
assert.strictEqual(inc2025.expenseTotal, 1700, 'Operative 2025 expense must ignore SV');
assert.strictEqual(inc2025.netResult, 1300, 'Operative 2025 net result must ignore SV');

const sum2025 = R.summarize(allDocs, accounts, R.periodRange('year', '2025-12'));
assert.strictEqual(sum2025.income, 3000);
assert.strictEqual(sum2025.expense, 1700);
assert.strictEqual(sum2025.net, 1300);

// 6. Balance sheet remains exactly balanced (diff === 0)
const bs2025 = R.balanceSheet(allDocs, accounts, '2025-12-31');
assert.strictEqual(bs2025.diff, 0, 'Balance sheet must remain balanced after SV');
assert.strictEqual(bs2025.assetsTotal, 1300);
assert.strictEqual(bs2025.equityTotal, 1300);

// 7. ARAP detection & release items
const arap = C.computeOpenArapItems(docs2025, 2025);
assert.strictEqual(arap.items.length, 1);
assert.strictEqual(arap.totalBalance, 240);
const releaseItems = C.buildArapReleaseItems({
  targetExpenseAccountId: '4710',
  amount: 20,
  description: 'Januar-Anteil KFZ',
  targetDate: '2026-01-01',
  accounts
});
assert.strictEqual(releaseItems.reduce((s, i) => s + i.amount, 0), 0);

// 8. Period locking (fiscal_periods)
const fps = [
  { period: '2025', year: 2025, status: 'closed' },
  { period: '2026-01', year: 2026, status: 'closed' },
  { period: '2026-02', year: 2026, status: 'open' }
];
assert.strictEqual(C.isPeriodLocked('2025-07-15', fps).locked, true);
assert.strictEqual(C.isPeriodLocked('2026-01-10', fps).locked, true);
assert.strictEqual(C.isPeriodLocked('2026-02-01', fps).locked, false);

// 9. parse.js recognizes SV doc type
assert.strictEqual(P.resolveDocType(svDoc), 'SV');
assert.ok(P.DOC_TYPE_KEYS.includes('SV'));

console.log('closing: alle Tests ok');