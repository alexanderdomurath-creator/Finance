// Ausführen: node test/payslip.test.js (synthetische Beispieldaten)
const assert = require('assert');
const PS = require('../payslip.js');

// 1) Betrags-Parser inkl. nachgestelltem SAP-Minus
assert.strictEqual(PS.parseSapAmount('4.500,00'), 4500);
assert.strictEqual(PS.parseSapAmount('750,25-'), -750.25);
assert.strictEqual(PS.parseSapAmount('-120,50'), -120.5);

// 2) Anonymisierung sensibler Daten
const sanitized = PS.sanitizePayslipText('IBAN DE89 3704 0044 0532 0130 00 SV-Nr 12 150390 M 012 Steuer-ID 12 345 678 901');
assert(!sanitized.includes('DE89'), 'IBAN muss maskiert werden');
assert(!sanitized.includes('150390'), 'SV-Nr muss maskiert werden');
assert(!sanitized.includes('345 678'), 'Steuer-ID muss maskiert werden');

// 3) Synthetischer SAP-Entgeltnachweis
const sampleSap = `
Musterfirma GmbH
Entgeltabrechnung für Monat 11.2026
Abrechnungszeitraum 01.11.2026 - 30.11.2026
Steuerklasse: 1  Zahltag: 27.11.2026
Grundgehalt                                  4.500,00
Prämie Quartal                                 500,00
Gesamt-Brutto                                5.000,00
Lohnsteuer                                     850,00-
Solidaritätszuschlag                             0,00
Kirchensteuer                                   68,00-
KV-Beitrag                                     380,00-
RV-Beitrag                                     465,00-
AV-Beitrag                                      65,00-
PV-Beitrag                                      95,00-
AG-Anteil KV                                   380,00
Steuer-Brutto                                5.000,00
Gesetzliches Netto                           3.077,00
Entgeltumwandlung bAV                          100,00-
Auszahlungsbetrag                            2.977,00
`;

const parsed = PS.parseSapPayslip(sampleSap);
assert.strictEqual(parsed.period, '2026-11');
assert.strictEqual(parsed.pay_date, '2026-11-27');
assert.strictEqual(parsed.employer, 'Musterfirma GmbH');
assert.strictEqual(parsed.tax_class, '1');
assert.strictEqual(parsed.gross_total, 5000);
assert.strictEqual(parsed.gross_bonus, 500);
assert.strictEqual(parsed.gross_base, 4500);
assert.strictEqual(parsed.tax_income, 850);
assert.strictEqual(parsed.tax_church, 68);
assert.strictEqual(parsed.sv_kv, 380);
assert.strictEqual(parsed.sv_rv, 465);
assert.strictEqual(parsed.sv_av, 65);
assert.strictEqual(parsed.sv_pv, 95);
assert.strictEqual(parsed.other_deductions, 100);
assert.strictEqual(parsed.net_statutory, 3077);
assert.strictEqual(parsed.net_payout, 2977);

// 4) Konsistenzprüfung inkl. Netto -> Auszahlung
const cons = PS.checkConsistency(parsed);
assert.strictEqual(cons.ok, true);
assert.strictEqual(cons.diff, 0);
assert.strictEqual(cons.totalTaxes, 918);
assert.strictEqual(cons.totalSv, 1005);
assert.strictEqual(cons.netToPayoutDiff, -100);
assert.strictEqual(cons.netToPayoutGap, 0);
assert.strictEqual(cons.netToPayoutOk, true);

// 5) Bank-Matching
const docs = [
  { id: 'doc-other', posting_date: '2026-11-20', amount: 50.00, text: 'Rückerstattung', category_account_id: '4990' },
  { id: 'doc-sal', posting_date: '2026-11-27', amount: 2977.00, text: 'Musterfirma GmbH Gehalt 11/2026', category_account_id: '4990' }
];
const match = PS.matchPayslipToDocuments(parsed, docs);
assert.strictEqual(match.status, 'matched_4990');
assert.strictEqual(match.matched.id, 'doc-sal');

// 6) Vormonatsvergleich
const prev = { ...parsed, period: '2026-10', gross_total: 4500, gross_bonus: 0, tax_income: 700, net_payout: 2627 };
const diff = PS.diffWithPrevious(parsed, prev);
assert.strictEqual(diff.dGross, 500);
assert.strictEqual(diff.dNet, 350);

// 7) Zeitraum-Aggregation für Dashboard
const sum = PS.summarizePayslips([parsed, prev], { fromMonth: '2026-10', toMonth: '2026-11' });
assert.strictEqual(sum.count, 2);
assert.strictEqual(sum.grossTotal, 9500);
assert.strictEqual(sum.netStatutory, 6154);
assert.strictEqual(sum.netPayout, 5604);
assert.strictEqual(sum.netToPayoutDiff, -550);
assert.strictEqual(sum.byMonth.length, 2);
assert.strictEqual(sum.byMonth[0].period, '2026-10');

// 8) Kurzbezeichnungen & unklassifizierte Einzelzeilen
const compactSap = `
Entgeltabrechnung 12/2026
Gesamtbrutto 4.000,00
LSt. 600,00-
SolZ 0,00
KiSt 48,00-
KV-AN 320,00-
RV-AN 372,00-
AV-AN 52,00-
PV-AN 76,00-
Sonderposition Test 15,00
Deutschlandticket 49,00-
Auszahlungsbetrag 2.483,00
`;
const compactParsed = PS.parseSapPayslip(compactSap);
assert.strictEqual(compactParsed.tax_income, 600);
assert.strictEqual(compactParsed.tax_church, 48);
assert.strictEqual(compactParsed.sv_kv, 320);
assert.strictEqual(compactParsed.sv_rv, 372);
assert.strictEqual(compactParsed.sv_av, 52);
assert.strictEqual(compactParsed.sv_pv, 76);
assert.strictEqual(compactParsed.other_deductions, 49);
assert(compactParsed.line_items.some(i => i.category === 'unclassified' && i.amount === 15), 'Unbekannte Lohnart muss in line_items landen');

// 9) Post-Netto-Abzüge & Überweisungszeile mit IBAN
const postNetSap = `
Entgeltabrechnung 12/2026
Gesamt-Brutto 4.000,00
Lohnsteuer 600,00-
KV-Beitrag 320,00-
RV-Beitrag 372,00-
AV-Beitrag 52,00-
PV-Beitrag 76,00-
Gesetzliches Netto 2.580,00
Firmenfitness Urban Sports 29,90 -
Mitarbeiterbeteiligung Parkplatz 45,00-
Überweisung DE89 3704 0044 0532 0130 00 2.505,10
`;
const postNetParsed = PS.parseSapPayslip(postNetSap);
assert.strictEqual(postNetParsed.net_statutory, 2580);
assert.strictEqual(postNetParsed.other_deductions, 74.9);
assert.strictEqual(postNetParsed.net_payout, 2505.1);
const postNetCons = PS.checkConsistency(postNetParsed);
assert.strictEqual(postNetCons.ok, true);
assert.strictEqual(postNetCons.netToPayoutOk, true);

// 7) Cleanup-Klassifizierung: nur explizite offene manuelle 1900/3000-Gehaltsbelege dürfen storniert werden
const cleanupDocs = [
  // Qualifiziert: verknüpft via matched_document_id
  {
    id: 'ps-manual-linked',
    source: 'manual',
    status: 'open',
    ember_receipt_id: null,
    fin_document_items: [
      { account_id: '1900', amount: 2500, description: 'Verrechnung' },
      { account_id: '3000', amount: -2500, description: 'Gehalt' }
    ]
  },
  // Qualifiziert: explizites Präfix "Gehaltsabrechnung "
  {
    id: 'ps-manual-prefix',
    source: 'manual',
    status: 'open',
    ember_receipt_id: null,
    fin_document_items: [
      { account_id: '1900', amount: 2400, description: 'Gehaltsabrechnung 2026-10 (Verrechnung)' },
      { account_id: '3000', amount: -2400, description: 'Gehaltsabrechnung 2026-10' }
    ]
  },
  // Geschützt: normaler Bankeingang auf Konto 3000
  {
    id: 'bank-salary-inflow',
    source: 'bank_import',
    status: 'cleared',
    ember_receipt_id: null,
    fin_document_items: [
      { account_id: '1010', amount: 2500, description: 'Arbeitgeber GmbH' },
      { account_id: '3000', amount: -2500, description: 'Gehalt' }
    ]
  },
  // Geschützt: ember-Beleg
  {
    id: 'ember-doc',
    source: 'manual',
    status: 'open',
    ember_receipt_id: 'emb-123',
    fin_document_items: [
      { account_id: '1900', amount: 42, description: 'Gehaltsabrechnung Test' },
      { account_id: '3000', amount: -42, description: 'Gehaltsabrechnung Test' }
    ]
  },
  // Geschützt: bereits storniert
  {
    id: 'already-reversed',
    source: 'manual',
    status: 'reversed',
    ember_receipt_id: null,
    fin_document_items: [
      { account_id: '1900', amount: 2500, description: 'Gehaltsabrechnung 2026-09 (Verrechnung)' },
      { account_id: '3000', amount: -2500, description: 'Gehaltsabrechnung 2026-09' }
    ]
  }
];
const cleanupPayslips = [
  { id: 'p1', matched_document_id: 'ps-manual-linked', line_items: [{ label: 'Grundgehalt', amount: 4000 }] },
  { id: 'p2', matched_document_id: 'bank-salary-inflow', line_items: [{ label: 'Bonus', amount: 500 }, { label: 'Lohnsteuer', amount: -600 }] }
];
const cls = PS.classifyPayslipCleanupDocs(cleanupDocs, cleanupPayslips);
assert.strictEqual(cls.payslipCount, 2);
assert.strictEqual(cls.lineItemCount, 3);
assert.deepStrictEqual(cls.manualClearingIds, ['ps-manual-linked', 'ps-manual-prefix']);
assert.strictEqual(cls.protectedBank3000Count, 1);

// 8) Defensiver Browser-Storage-Purge: bewahrt Toggle & Demo-Container
const makeStore = (init) => {
  const m = new Map(Object.entries(init));
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => m.delete(k),
    has: (k) => m.has(k)
  };
};
const ls = makeStore({
  'stash.hideSalary.v1': '1',
  'stash.payslip.draft': '{}',
  'custom_brutto_netto_cache': '123',
  'stash_dash_collapsed_v1': '[]'
});
const ss = makeStore({
  'stash.demo.state.v1': '{}',
  'is_demo': '1',
  'gehaltsabrechnung_tmp': 'abc'
});
const removedKeys = PS.purgePayslipBrowserStorage(ls, ss);
assert.deepStrictEqual(removedKeys.sort(), ['custom_brutto_netto_cache', 'gehaltsabrechnung_tmp', 'stash.payslip.draft']);
assert.strictEqual(ls.has('stash.hideSalary.v1'), true);
assert.strictEqual(ls.has('stash_dash_collapsed_v1'), true);
assert.strictEqual(ss.has('stash.demo.state.v1'), true);
assert.strictEqual(ss.has('is_demo'), true);

console.log('payslip: alle Tests ok');
