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

console.log('payslip: alle Tests ok');
