// Tests für invoices.js, LedgerService (Rechnung + Ausgleich + Storno) & Doppelzählungs-Schutz
const assert = require('assert');
const FinInvoices = require('../invoices.js');
const FinReport = require('../report.js');

const ACCOUNTS = [
  { id: '1000', name: 'Bank & Kasse', account_class: 'asset', parent_id: null, is_active: true },
  { id: '1010', name: 'DKB Giro', account_class: 'asset', parent_id: '1000', is_active: true },
  { id: '2100', name: 'Kreditkarten & Verbindlichkeiten', account_class: 'liability', parent_id: null, is_active: true },
  { id: '2110', name: 'DKB Visa', account_class: 'liability', parent_id: '2100', is_active: true },
  { id: '2120', name: 'Sonstige Verbindlichkeiten', account_class: 'liability', parent_id: '2100', is_active: true },
  { id: '4200', name: 'Arbeit & Bildung', account_class: 'expense', parent_id: null, is_active: true },
  { id: '4220', name: 'Arbeitsmittel & Software', account_class: 'expense', parent_id: '4200', is_active: true },
  { id: '4300', name: 'Wohnen', account_class: 'expense', parent_id: null, is_active: true },
  { id: '4320', name: 'Strom/Gas', account_class: 'expense', parent_id: '4300', is_active: true },
  { id: '4990', name: 'Klärungskonto', account_class: 'expense', parent_id: null, is_active: true }
];

const COST_OBJECTS = [
  { id: 'co-1', code: '1000-WOHNEN', name: 'Wohnen & Fixkosten', type: 'COST_CENTER', status: 'ACTIVE' },
  { id: 'co-2', code: 'IO-2026-DEV', name: 'Entwicklung', type: 'INTERNAL_ORDER', status: 'ACTIVE' }
];

// 1. PDF-Seitenauswahl & Gemini-Request
const pages12 = FinInvoices.selectPdfPagesForVision(12, 8);
assert.deepStrictEqual(pages12.pages, [1, 2, 3, 4, 5, 6, 11, 12]);
assert.strictEqual(pages12.truncated, true);

const geminiReq = FinInvoices.buildGeminiInvoiceRequest({
  images: [{ mimeType: 'image/jpeg', base64Data: 'AAAA' }, { mimeType: 'image/jpeg', base64Data: 'BBBB' }],
  accounts: ACCOUNTS,
  costObjects: COST_OBJECTS,
  pageInfo: pages12
});
assert.strictEqual(geminiReq.contents[0].parts.length, 3);
assert.strictEqual(geminiReq.generationConfig.responseSchema, FinInvoices.INVOICE_GEMINI_SCHEMA);
assert.ok(!geminiReq.contents[0].parts[0].text.includes('4300 (Wohnen)'), 'Sammelkonto 4300 darf nicht als Sachkonto vorgeschlagen werden');

// 2. JSON-Validierung, Normalisierung & Sammelkonto-Filter
const rawAi = '```json\n{\n  "vendor_name": "Stadtwerke GmbH",\n  "vendor_iban": "de89 3704 0044 0532 0130 00",\n  "payment_reference": "KD-998811",\n  "invoice_number": "RE-2026-042",\n  "invoice_date": "01.12.2026",\n  "due_date": "15.12.2026",\n  "total_amount": "1.234,56 €",\n  "currency": "eur",\n  "tax_amount": "197,11",\n  "suggested_gl_account": "4300",\n  "suggested_cost_center": "1000-WOHNEN",\n  "suggested_internal_order": null,\n  "line_items": [{ "description": "Strom Abschlag", "quantity": "1", "unit_price": "1234,56", "total_price": "1234,56" }],\n  "confidence": 1.4,\n  "notes": "Mehrseitig geprüft",\n}\n```';
const parsed = FinInvoices.parseAndValidateInvoiceJson(rawAi, { accounts: ACCOUNTS, costObjects: COST_OBJECTS });
assert.strictEqual(parsed.vendor_name, 'Stadtwerke GmbH');
assert.strictEqual(parsed.vendor_iban, 'DE89370400440532013000');
assert.strictEqual(parsed.invoice_date, '2026-12-01');
assert.strictEqual(parsed.due_date, '2026-12-15');
assert.strictEqual(parsed.total_amount, 1234.56);
assert.strictEqual(parsed.tax_amount, 197.11);
assert.strictEqual(parsed.currency, 'EUR');
assert.strictEqual(parsed.suggested_gl_account, null, 'Sammelkonto 4300 muss herausgefiltert werden');
assert.strictEqual(parsed.confidence, 1);

const parsedLeaf = FinInvoices.parseAndValidateInvoiceJson({
  vendor_name: 'Hetzner',
  total_amount: 19.99,
  currency: 'EUR',
  suggested_gl_account: '4220',
  line_items: [],
  confidence: 0.91
}, { accounts: ACCOUNTS });
assert.strictEqual(parsedLeaf.suggested_gl_account, '4220');
assert.strictEqual(FinInvoices.resolvePayableAccountId(ACCOUNTS), '2120');

// 3. CSV-Matching & Score-Gewichtungen
const inv1 = {
  id: 'inv-1',
  vendor_name: 'Stadtwerke GmbH',
  vendor_iban: 'DE89370400440532013000',
  invoice_number: 'RE-2026-042',
  payment_reference: 'KD-998811',
  invoice_date: '2026-12-01',
  due_date: '2026-12-15',
  total_amount: 120.00,
  open_amount: 120.00,
  clearing_status: 'open'
};

// Exakter Treffer: 45 + 20 + 15 + 20 = 100
const mExact = FinInvoices.matchCsvRowToInvoices({
  postingDate: '2026-12-14',
  amount: -120.00,
  counterparty: 'Stadtwerke GmbH',
  counterpartyIban: 'DE89 3704 0044 0532 0130 00',
  purpose: 'Abschlag RE-2026-042'
}, [inv1]);
assert.strictEqual(mExact.tier, 'strong');
assert.strictEqual(mExact.preselect, true);
assert.strictEqual(mExact.best.score, 100);

// Teilzahlung: 30 + 20 + 15 + 20 = 85
const mPartial = FinInvoices.matchCsvRowToInvoices({
  postingDate: '2026-12-14',
  amount: -50.00,
  counterparty: 'Stadtwerke GmbH',
  rawPurpose: 'Teilzahlung DE89370400440532013000 KD-998811',
  purpose: 'Teilzahlung [IBAN] KD-998811'
}, [inv1]);
assert.strictEqual(mPartial.tier, 'strong');
assert.strictEqual(mPartial.best.score, 85);
assert.strictEqual(mPartial.best.isPartial, true);
assert.strictEqual(mPartial.best.remainingAfter, 70);

// Mehrdeutiger Treffer (Abstand < 15 Punkte)
const inv2 = { ...inv1, id: 'inv-2', invoice_number: 'RE-2026-043', payment_reference: 'KD-000' };
const mAmbig = FinInvoices.matchCsvRowToInvoices({
  postingDate: '2026-12-14',
  amount: -120.00,
  counterparty: 'Stadtwerke GmbH',
  counterpartyIban: 'DE89370400440532013000',
  purpose: 'Abschlag RE-2026-042'
}, [inv1, inv2]);
// inv1 = 100, inv2 = 45 + 20 + 0 + 20 = 85 -> Differenz = 15 -> genau stark!
assert.strictEqual(mAmbig.tier, 'strong');

const inv3 = { ...inv2, invoice_number: 'RE-2026-042' }; // identische Referenz -> Gleichstand 100 vs 100
const mTie = FinInvoices.matchCsvRowToInvoices({
  postingDate: '2026-12-14',
  amount: -120.00,
  counterparty: 'Stadtwerke GmbH',
  counterpartyIban: 'DE89370400440532013000',
  purpose: 'Abschlag RE-2026-042'
}, [inv1, inv3]);
assert.strictEqual(mTie.tier, 'possible');
assert.strictEqual(mTie.ambiguous, true);
assert.strictEqual(mTie.preselect, false);

// Zufluss (positiv) -> 0 Punkte Betrag -> none
const mInflow = FinInvoices.matchCsvRowToInvoices({
  postingDate: '2026-12-14',
  amount: 120.00,
  counterparty: 'Stadtwerke GmbH',
  purpose: 'Erstattung RE-2026-042'
}, [inv1]);
assert.strictEqual(mInflow.tier, 'none');

// 4. End-to-End Buchungsfluss (Rechnung -> Teilzahlung -> Vollzahlung -> Storno) ohne Doppelzählung
(async () => {
  const { DemoStorage } = await import('../demoStorage.js');
  const { LedgerService } = await import('../ledger.js');
  const seed = {
    seedVersion: 1,
    tables: {
      fin_accounts: ACCOUNTS,
      fin_cost_objects: COST_OBJECTS,
      fin_merchants: [],
      fin_documents: [],
      fin_document_items: [],
      fin_invoices: [],
      fin_invoice_clearings: []
    }
  };
  const demo = new DemoStorage(seed);
  const sb = {
    from: (...a) => demo.from(...a),
    rpc: (...a) => demo.rpc(...a)
  };
  const ledger = new LedgerService(sb);

  const booked = await ledger.postInvoiceDocument({
    vendorName: 'Hetzner Online GmbH',
    vendorIban: 'DE89370400440532013000',
    invoiceNumber: 'RE-100',
    invoiceDate: '2026-12-01',
    dueDate: '2026-12-15',
    totalAmount: 120,
    glAccountId: '4220',
    payableAccountId: '2120',
    costObjectId: 'co-1'
  });
  assert.strictEqual(booked.invoice.clearing_status, 'open');
  assert.strictEqual(booked.invoice.open_amount, 120);

  const loadDocs = () => {
    const docs = demo.getTable('fin_documents');
    const items = demo.getTable('fin_document_items');
    return docs.map((d) => ({
      ...d,
      fin_document_items: items.filter((it) => it.document_id === d.id)
    }));
  };

  const range = FinReport.periodRange('month', '2026-12');
  let guv = FinReport.summarize(loadDocs(), ACCOUNTS, range);
  let nw = FinReport.netWorth(loadDocs(), ACCOUNTS);
  let co = FinReport.costObjectReport(loadDocs(), ACCOUNTS, COST_OBJECTS, range);
  assert.strictEqual(guv.expense, 120);
  assert.strictEqual(nw.liabilities, -120);
  assert.strictEqual(co.rows[0].ist, 120);

  // Teilzahlung 50 EUR
  const clr1 = await ledger.clearInvoiceWithPayment({
    invoice: booked.invoice,
    bankAccountId: '1010',
    amount: 50,
    clearingDate: '2026-12-10'
  });
  assert.strictEqual(clr1.openAmount, 70);
  assert.strictEqual(clr1.clearingStatus, 'partially_cleared');

  guv = FinReport.summarize(loadDocs(), ACCOUNTS, range);
  nw = FinReport.netWorth(loadDocs(), ACCOUNTS);
  co = FinReport.costObjectReport(loadDocs(), ACCOUNTS, COST_OBJECTS, range);
  assert.strictEqual(guv.expense, 120, 'Keine Doppelzählung in GuV bei Teilzahlung');
  assert.strictEqual(co.rows[0].ist, 120, 'Keine Doppelzählung in Kostenstelle bei Teilzahlung');
  assert.strictEqual(nw.liabilities, -70);
  assert.strictEqual(nw.assets, -50);
  assert.strictEqual(nw.net, -120);

  // Restzahlung 70 EUR
  const invUpdated = demo.getTable('fin_invoices').find((i) => i.id === booked.invoice.id);
  const clr2 = await ledger.clearInvoiceWithPayment({
    invoice: invUpdated,
    bankAccountId: '1010',
    amount: 70,
    clearingDate: '2026-12-14'
  });
  assert.strictEqual(clr2.openAmount, 0);
  assert.strictEqual(clr2.clearingStatus, 'cleared');

  guv = FinReport.summarize(loadDocs(), ACCOUNTS, range);
  nw = FinReport.netWorth(loadDocs(), ACCOUNTS);
  assert.strictEqual(guv.expense, 120, 'Keine Doppelzählung in GuV bei Vollausgleich');
  assert.strictEqual(nw.liabilities, 0);
  assert.strictEqual(nw.assets, -120);
  assert.strictEqual(nw.net, -120);

  // Ausgleich lösen (Storno der zweiten Zahlung)
  const invAfter = demo.getTable('fin_invoices').find((i) => i.id === booked.invoice.id);
  const rev = await ledger.reverseInvoiceClearing({ clearing: clr2.clearing, invoice: invAfter });
  assert.strictEqual(rev.openAmount, 70);
  assert.strictEqual(rev.clearingStatus, 'partially_cleared');
  nw = FinReport.netWorth(loadDocs(), ACCOUNTS);
  assert.strictEqual(nw.liabilities, -70);

  // Duplikat-Erkennung für doppelte Bonfoto-Posten (z. B. Müller #7406, 2026-12-23, 1,99 €)
  const dupSample = [
    {
      id: 'inv-1',
      vendor_name: 'Müller',
      invoice_number: '7406',
      invoice_date: '2026-12-23',
      total_amount: 1.99,
      clearing_status: 'open',
      dms_ref: null,
      created_at: '2026-12-23T10:00:00Z'
    },
    {
      id: 'inv-2',
      vendor_name: 'Müller',
      invoice_number: '7406',
      invoice_date: '2026-12-23',
      total_amount: 1.99,
      clearing_status: 'open',
      dms_ref: { provider: 'supabase', bucket: 'dms-receipts', path: 'u1/2026/12/mueller.jpg', fileHash: 'hash7406' },
      created_at: '2026-12-23T10:01:00Z'
    },
    {
      id: 'inv-3',
      vendor_name: 'Müller',
      invoice_number: '7406',
      invoice_date: '2026-12-23',
      total_amount: 1.99,
      clearing_status: 'reversed',
      dms_ref: null,
      created_at: '2026-12-23T09:00:00Z'
    }
  ];
  const groups = FinInvoices.findDuplicateInvoiceGroups(dupSample);
  assert.strictEqual(groups.length, 1);
  assert.strictEqual(groups[0].keeper.id, 'inv-2', 'Eintrag mit DMS-Referenz sollte bevorzugt Keeper sein');
  assert.strictEqual(groups[0].duplicates.length, 1);
  assert.strictEqual(groups[0].duplicates[0].id, 'inv-1');
  assert.ok(groups[0].dmsSource);

  // 5. Neue Innenaufträge: Auto-Nummer >= 10001 & strikte Validierung (genau 1 aktive Kostenstelle)
  assert.strictEqual(FinInvoices.nextInternalOrderNumber([]), '10001');
  assert.strictEqual(FinInvoices.nextInternalOrderNumber(COST_OBJECTS), '10001');
  const coWithNumeric = [
    ...COST_OBJECTS,
    { id: 'co-3', code: '10005', name: 'Reise Berlin', type: 'INTERNAL_ORDER', status: 'ACTIVE', parent_cost_object_id: 'co-1' },
    { id: 'co-4', code: '5000', name: 'Reisen', type: 'COST_CENTER', status: 'ACTIVE' },
    { id: 'co-5', code: '9000', name: 'Alt', type: 'COST_CENTER', status: 'CLOSED' }
  ];
  assert.strictEqual(FinInvoices.nextInternalOrderNumber(coWithNumeric), '10006');

  assert.strictEqual(FinInvoices.validateNewInternalOrder({ code: '10000', name: 'Zu klein', parentCostCenterId: 'co-4', costObjects: coWithNumeric }).ok, false);
  assert.strictEqual(FinInvoices.validateNewInternalOrder({ code: 'IO-99', name: 'Nicht numerisch', parentCostCenterId: 'co-4', costObjects: coWithNumeric }).ok, false);
  assert.strictEqual(FinInvoices.validateNewInternalOrder({ code: '10005', name: 'Kollision', parentCostCenterId: 'co-4', costObjects: coWithNumeric }).ok, false);
  assert.strictEqual(FinInvoices.validateNewInternalOrder({ code: '10006', name: '', parentCostCenterId: 'co-4', costObjects: coWithNumeric }).ok, false);
  assert.strictEqual(FinInvoices.validateNewInternalOrder({ code: '10006', name: 'Ohne KSt', parentCostCenterId: '', costObjects: coWithNumeric }).ok, false);
  assert.strictEqual(FinInvoices.validateNewInternalOrder({ code: '10006', name: 'Abg. KSt', parentCostCenterId: 'co-5', costObjects: coWithNumeric }).ok, false);
  const validIo = FinInvoices.validateNewInternalOrder({ code: '10006', name: 'Dienstreise Hamburg', parentCostCenterId: 'co-4', costObjects: coWithNumeric });
  assert.strictEqual(validIo.ok, true);
  assert.strictEqual(validIo.code, '10006');
  assert.strictEqual(validIo.parentCostCenter.id, 'co-4');

  // 6. Bug-1-Regression: 4100, 4200, 4800 ohne Unterkonten sind direkt bebuchbar; echte Sammelkonten (4300) bleiben gesperrt
  const STASH_EXPENSE_ACCOUNTS = [
    { id: '1000', name: 'Bank & Kasse', account_class: 'asset', parent_id: null, is_active: true },
    { id: '1010', name: 'DKB Giro', account_class: 'asset', parent_id: '1000', is_active: true },
    { id: '2100', name: 'Verbindlichkeiten', account_class: 'liability', parent_id: null, is_active: true },
    { id: '2120', name: 'Sonstige Verbindlichkeiten', account_class: 'liability', parent_id: '2100', is_active: true },
    { id: '4100', name: 'Lebensmittel', account_class: 'expense', parent_id: null, is_active: true },
    { id: '4200', name: 'Drogerie & Haushalt', account_class: 'expense', parent_id: null, is_active: true },
    { id: '4300', name: 'Wohnen', account_class: 'expense', parent_id: null, is_active: true },
    { id: '4310', name: 'Miete', account_class: 'expense', parent_id: '4300', is_active: true },
    { id: '4320', name: 'Strom/Gas', account_class: 'expense', parent_id: '4300', is_active: true },
    { id: '4800', name: 'Abschreibungen', account_class: 'expense', parent_id: null, is_active: true },
    { id: '4900', name: 'Inventurdifferenzen & Verderb', account_class: 'expense', parent_id: null, is_active: true },
    { id: '4990', name: 'Klärungskonto', account_class: 'expense', parent_id: null, is_active: true }
  ];
  assert.strictEqual(FinInvoices.isSummaryAccount('4100', STASH_EXPENSE_ACCOUNTS), false);
  assert.strictEqual(FinInvoices.isSummaryAccount('4200', STASH_EXPENSE_ACCOUNTS), false);
  assert.strictEqual(FinInvoices.isSummaryAccount('4800', STASH_EXPENSE_ACCOUNTS), false);
  assert.strictEqual(FinInvoices.isSummaryAccount('4900', STASH_EXPENSE_ACCOUNTS), false);
  assert.strictEqual(FinInvoices.isSummaryAccount('4300', STASH_EXPENSE_ACCOUNTS), true);
  assert.strictEqual(FinInvoices.isSummaryAccount('1000', STASH_EXPENSE_ACCOUNTS), true);
  assert.strictEqual(FinInvoices.isBookableInvoiceGlAccount('4100', STASH_EXPENSE_ACCOUNTS), true);
  assert.strictEqual(FinInvoices.isBookableInvoiceGlAccount('4200', STASH_EXPENSE_ACCOUNTS), true);
  assert.strictEqual(FinInvoices.isBookableInvoiceGlAccount('4800', STASH_EXPENSE_ACCOUNTS), true);
  assert.strictEqual(FinInvoices.isBookableInvoiceGlAccount('4900', STASH_EXPENSE_ACCOUNTS), true);
  assert.strictEqual(FinInvoices.isBookableInvoiceGlAccount('4300', STASH_EXPENSE_ACCOUNTS), false);
  assert.strictEqual(FinInvoices.isBookableInvoiceGlAccount('4310', STASH_EXPENSE_ACCOUNTS), true);
  assert.strictEqual(FinInvoices.isBookableInvoiceGlAccount('4990', STASH_EXPENSE_ACCOUNTS), false);
  assert.strictEqual(FinInvoices.FALLBACK_SUMMARY_ACCOUNTS.has('4100'), false);
  assert.strictEqual(FinInvoices.FALLBACK_SUMMARY_ACCOUNTS.has('4200'), false);
  assert.strictEqual(FinInvoices.FALLBACK_SUMMARY_ACCOUNTS.has('4800'), false);

  // 7. Bug-2-Regression: Gleichzeitige postInvoiceDocument-Aufrufe für denselben Beleg erzeugen nur 1 Eintrag
  const beforeDocs = demo.getTable('fin_documents').length;
  const beforeInvs = demo.getTable('fin_invoices').length;
  const dupCallPayload = {
    vendorName: 'DM Drogerie',
    invoiceNumber: 'DM-2026-001',
    invoiceDate: '2026-12-26',
    totalAmount: 24.90,
    glAccountId: '4200',
    payableAccountId: '2120'
  };
  const results = await Promise.allSettled([
    ledger.postInvoiceDocument(dupCallPayload),
    ledger.postInvoiceDocument(dupCallPayload)
  ]);
  const okCount = results.filter((r) => r.status === 'fulfilled').length;
  const errCount = results.filter((r) => r.status === 'rejected').length;
  assert.strictEqual(okCount, 1, 'Genau ein gleichzeitiger Buchungsaufruf darf erfolgreich sein');
  assert.strictEqual(errCount, 1, 'Der zweite gleichzeitige Aufruf muss abgelehnt werden');
  assert.strictEqual(demo.getTable('fin_documents').length, beforeDocs + 1);
  assert.strictEqual(demo.getTable('fin_invoices').length, beforeInvs + 1);

  // 8. OP-Matching: normalizePartnerName, partnerNamesMatch & Apotheke-Regressionsfall
  assert.strictEqual(FinInvoices.normalizePartnerName('  Apotheke am Weißen Wall!  '), 'apotheke am weissen wall');
  assert.strictEqual(FinInvoices.normalizePartnerName('Bäckerei Müller & Söhne GmbH'), 'baeckerei mueller soehne gmbh');
  assert.strictEqual(FinInvoices.partnerNamesMatch('Apotheke am Weißen Wall', 'Apotheke Am Weissen Wa'), true);
  assert.strictEqual(FinInvoices.partnerNamesMatch('Müller-Bürobedarf GmbH', 'Mueller Buer'), true); // 12-Zeichen-Prefix
  assert.strictEqual(FinInvoices.partnerNamesMatch('REWE Markt', 'Aldi Süd'), false);

  const invApotheke = {
    id: 'inv-apo-1',
    vendor_name: 'Apotheke am Weißen Wall',
    vendor_iban: null,
    invoice_number: '184999',
    payment_reference: 'Rechnung 184999',
    invoice_date: '2026-12-22',
    due_date: null,
    total_amount: 5.00,
    open_amount: 5.00,
    payable_account_id: '2120',
    clearing_status: 'open'
  };
  const mApo = FinInvoices.matchCsvRowToInvoices({
    postingDate: '2026-12-22',
    amount: -5.00,
    counterparty: 'Apotheke Am Weissen Wa',
    purpose: 'VISA Debitkartenumsatz vom 22.12.2026'
  }, [invApotheke]);
  assert.strictEqual(mApo.tier, 'strong', 'Apotheke-Testpaar muss als starker OP-Match erkannt werden');
  assert.strictEqual(mApo.preselect, true);
  assert.strictEqual(mApo.best.partnerMatched, true);
  assert.strictEqual(mApo.best.score, 80); // 45 Betrag + 15 Partner + 20 Datum

  // Gleicher Betrag + Datum ±7 Tage, aber völlig anderer Partner -> unsicherer Vorschlag (nicht vorausgewählt)
  const mDiffPartner = FinInvoices.matchCsvRowToInvoices({
    postingDate: '2026-12-24',
    amount: -5.00,
    counterparty: 'Kiosk Hauptbahnhof',
    purpose: 'Einkauf'
  }, [invApotheke]);
  assert.strictEqual(mDiffPartner.tier, 'possible', 'Ohne Partner-Match nur unsicherer/manueller Vorschlag');
  assert.strictEqual(mDiffPartner.preselect, false);

  // 9. Vorrang des OP-Matchings vor Auto-Kategorisierungsregeln im BankImporter
  const { BankImporter } = await import('../importer.js');
  const FinRules = require('../rules.js');
  globalThis.FinInvoices = FinInvoices;
  globalThis.FinRules = FinRules;
  const opSeed = {
    seedVersion: 2,
    tables: {
      fin_accounts: [
        ...ACCOUNTS,
        { id: '4630', name: 'Gesundheit', account_class: 'expense', parent_id: null, is_active: true }
      ],
      fin_cost_objects: [],
      fin_merchants: [],
      fin_documents: [],
      fin_document_items: [],
      fin_invoices: [],
      fin_invoice_clearings: [],
      fin_category_rules: [
        { id: 'r-apo', keyword: 'apotheke', account_id: '4630', hits: 5, source: 'manual' }
      ]
    }
  };
  const opDemo = new DemoStorage(opSeed);
  const opSb = { from: (...a) => opDemo.from(...a), rpc: (...a) => opDemo.rpc(...a) };
  const opLedger = new LedgerService(opSb);
  const opImporter = new BankImporter(opSb, opLedger);

  // Offene Eingangsrechnung "Apotheke am Weißen Wall", 5,00 € auf 2120 anlegen
  await opLedger.postInvoiceDocument({
    vendorName: 'Apotheke am Weißen Wall',
    invoiceNumber: '184999',
    invoiceDate: '2026-12-22',
    totalAmount: 5.00,
    glAccountId: '4630',
    payableAccountId: '2120'
  });

  // Bankumsatz importieren (ohne manuell vorbestätigte invoiceMatches -> Auto-Vorrang!)
  const opStats1 = await opImporter.importCsvFile(null, 'dkb_giro', {
    bankAccountId: '1010',
    previewDedupeDone: true,
    previewData: {
      profileKey: 'dkb_giro',
      profile: { accountId: '1010' },
      ignoredZero: 0,
      skippedInvalid: 0,
      rows: [{
        docDate: '2026-12-22',
        postingDate: '2026-12-22',
        amount: -5.00,
        counterparty: 'Apotheke Am Weissen Wa',
        purpose: 'VISA Debitkartenumsatz vom 22.12.2026'
      }]
    }
  });
  assert.strictEqual(opStats1.clearedInvoices, 1, 'Offener Posten auf 2120 muss Vorrang vor Auto-Regel haben');
  assert.strictEqual(opStats1.autoCategorized, 0, 'Auto-Regel Apotheke -> 4630 darf nicht greifen');
  const clearedApoInv = opDemo.getTable('fin_invoices').find((i) => i.invoice_number === '184999');
  assert.strictEqual(clearedApoInv.clearing_status, 'cleared');
  assert.strictEqual(clearedApoInv.open_amount, 0);

  // Zweite Apotheke-Zahlung ohne offenen Posten -> jetzt darf die Regel Apotheke -> 4630 greifen
  const opStats2 = await opImporter.importCsvFile(null, 'dkb_giro', {
    bankAccountId: '1010',
    previewDedupeDone: true,
    previewData: {
      profileKey: 'dkb_giro',
      profile: { accountId: '1010' },
      ignoredZero: 0,
      skippedInvalid: 0,
      rows: [{
        docDate: '2026-12-23',
        postingDate: '2026-12-23',
        amount: -9.95,
        counterparty: 'Apotheke Am Weissen Wa',
        purpose: 'VISA Debitkartenumsatz vom 23.12.2026'
      }]
    }
  });
  assert.strictEqual(opStats2.clearedInvoices, 0);
  assert.strictEqual(opStats2.autoCategorized, 1, 'Ohne offenen Posten greift die Auto-Regel');

  // === Kontierungssplit (FB60-Logik): Live-Differenz & Validierung ===
  {
    const splitAccounts = [
      { id: '1300', name: 'Forderungen', is_active: true },
      { id: '1310', name: 'Forderungen / Auslagen', parent_id: '1300', is_active: true },
      { id: '1320', name: 'Pfandguthaben', parent_id: '1300', is_active: true },
      { id: '1500', name: 'Sammelkonto Bestand', is_active: true, is_summary: true },
      { id: '4100', name: 'Lebensmittel', is_active: true },
      { id: '4500', name: 'Freizeit', is_active: true },
      { id: '4560', name: 'Alkohol', parent_id: '4500', is_active: true },
      { id: '4990', name: 'Klärungskonto', is_active: true }
    ];

    const okMulti = FinInvoices.validateInvoiceSplits({
      totalAmount: 100.00,
      accounts: splitAccounts,
      splits: [
        { glAccountId: '4100', amount: 42.50, description: 'Lebensmittel' },
        { glAccountId: '4560', amount: 14.02, description: 'Alkohol' },
        { glAccountId: '1320', amount: 3.48, description: 'Pfand' },
        { glAccountId: '1310', amount: 40.00, description: 'Auslage' }
      ]
    });
    assert.strictEqual(okMulti.ok, true);
    assert.strictEqual(okMulti.balanced, true);
    assert.strictEqual(okMulti.sum, 100);
    assert.strictEqual(okMulti.diff, 0);
    assert.strictEqual(okMulti.normalizedSplits.length, 4);

    // Float-Präzision: 0.1 + 0.2 === 0.3
    const okFloat = FinInvoices.validateInvoiceSplits({
      totalAmount: 0.30,
      accounts: splitAccounts,
      splits: [
        { glAccountId: '4100', amount: 0.10 },
        { glAccountId: '4560', amount: 0.20 }
      ]
    });
    assert.strictEqual(okFloat.ok, true);
    assert.strictEqual(okFloat.balanced, true);
    assert.strictEqual(okFloat.diff, 0);

    // Offen > 0
    const openDiff = FinInvoices.validateInvoiceSplits({
      totalAmount: 100.00,
      accounts: splitAccounts,
      splits: [{ glAccountId: '4100', amount: 56.52 }]
    });
    assert.strictEqual(openDiff.ok, false);
    assert.strictEqual(openDiff.balanced, false);
    assert.strictEqual(openDiff.diff, 43.48);

    // Überzogen < 0
    const overDiff = FinInvoices.validateInvoiceSplits({
      totalAmount: 50.00,
      accounts: splitAccounts,
      splits: [
        { glAccountId: '4100', amount: 30.00 },
        { glAccountId: '4560', amount: 25.00 }
      ]
    });
    assert.strictEqual(overDiff.ok, false);
    assert.strictEqual(overDiff.diff, -5);

    // Sammelkonto, 4990 und Betrag <= 0 ablehnen
    const badSummary = FinInvoices.validateInvoiceSplits({
      totalAmount: 10.00,
      accounts: splitAccounts,
      splits: [{ glAccountId: '1300', amount: 10.00 }]
    });
    assert.strictEqual(badSummary.ok, false);
    const bad1500 = FinInvoices.validateInvoiceSplits({
      totalAmount: 10.00,
      accounts: splitAccounts,
      splits: [{ glAccountId: '1500', amount: 10.00 }]
    });
    assert.strictEqual(bad1500.ok, false);
    const bad4990 = FinInvoices.validateInvoiceSplits({
      totalAmount: 10.00,
      accounts: splitAccounts,
      splits: [{ glAccountId: '4990', amount: 10.00 }]
    });
    assert.strictEqual(bad4990.ok, false);
    const badAmt = FinInvoices.validateInvoiceSplits({
      totalAmount: 10.00,
      accounts: splitAccounts,
      splits: [{ glAccountId: '4100', amount: 0 }]
    });
    assert.strictEqual(badAmt.ok, false);

    // Fallback-Sammelkonten enthalten 1500
    assert.strictEqual(FinInvoices.FALLBACK_SUMMARY_ACCOUNTS.has('1500'), true);
  }

  console.log('invoices.test.js OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
