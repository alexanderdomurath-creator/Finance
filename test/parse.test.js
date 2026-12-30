// Ausführen: node test/parse.test.js  (synthetische Beispieldaten, keine echten Kontodaten)
const assert = require('assert');
const P = require('../parse.js');

(async () => {
  assert.strictEqual(P.parseNumber('-1.234,56'), -1234.56);
  assert.strictEqual(P.parseNumber('12,5 €'), 12.5);
  assert.strictEqual(P.parseNumber('1,234.56'), 1234.56);
  assert.strictEqual(P.parseNumber('0.123456'), 0.123456);
  assert.strictEqual(P.parseDate('05.03.24'), '2024-03-05');
  assert.strictEqual(P.parseDate('2024-03-05T10:00:00Z'), '2024-03-05');

  const s = P.stripSensitive('Miete März DE89 3704 0044 0532 0130 00 Mandatsreferenz: M123456 Gläubiger-ID DE98ZZZ09999999999');
  assert.ok(!/DE89|M123456|DE98/.test(s), s);
  assert.ok(s.startsWith('Miete März'));

  // DKB Giro mit Metazeilen vor der Kopfzeile, zwei identische Kaffee-Buchungen, eine vorgemerkte Zeile
  const giro = [
    ['Konto', 'Girokonto DE00 0000 0000 0000 0000 00'], [],
    ['Buchungsdatum','Wertstellung','Status','Zahlungspflichtige*r','Zahlungsempfänger*in','Verwendungszweck','Umsatztyp','IBAN','Betrag (€)','Gläubiger-ID','Mandatsreferenz','Kundenreferenz'],
    ['05.03.24','05.03.24','Gebucht','Ich','Cafe Mitte','Kaffee','Ausgang','DE02120300000000202051','-3,50','','',''],
    ['05.03.24','05.03.24','Gebucht','Ich','Cafe Mitte','Kaffee','Ausgang','DE02120300000000202051','-3,50','','',''],
    ['06.03.24','06.03.24','Vorgemerkt','Ich','Rewe','Einkauf','Ausgang','','-20,00','','',''],
    ['01.03.24','01.03.24','Gebucht','Arbeitgeber GmbH','Ich','Gehalt','Eingang','','2.500,00','','',''],
    ['02.03.24','02.03.24','Gebucht','Ich','Trade Republic Bank GmbH','Sparplan','Ausgang','','-200,00','','',''],
  ];
  const g = await P.parseRows(giro);
  assert.strictEqual(g.profileId, 'dkb_giro');
  assert.strictEqual(g.transactions.length, 4);
  assert.strictEqual(g.skipped, 1);
  assert.strictEqual(g.transactions[0].counterparty, 'Cafe Mitte');
  assert.strictEqual(g.transactions[2].counterparty, 'Arbeitgeber GmbH');
  assert.notStrictEqual(g.transactions[0].raw_hash, g.transactions[1].raw_hash, 'identische Buchungen müssen unterscheidbar bleiben');
  const g2 = await P.parseRows(giro);
  assert.strictEqual(g2.transactions[0].raw_hash, g.transactions[0].raw_hash, 'Hash muss stabil sein');
  assert.ok(g.transactions[3].is_transfer, 'TR-Sparplan = Umbuchung');
  assert.ok(!g.transactions[0].is_transfer);

  // DKB Visa
  const visa = [
    ['Belegdatum','Wertstellung','Status','Beschreibung','Umsatztyp','Betrag (€)','Fremdwährungsbetrag'],
    ['10.03.24','11.03.24','Gebucht','AMAZON EU','Ausgang','-19,99',''],
  ];
  const v = await P.parseRows(visa);
  assert.strictEqual(v.profileId, 'dkb_visa');
  assert.strictEqual(v.transactions[0].amount, -19.99);

  // Trade Republic: Kauf, Verkauf, Dividende, Übertrag raus, Karte
  const tr = [
    ['datetime','date','account_type','category','type','asset_class','name','symbol','shares','price','amount','fee','tax','currency','description','transaction_id'],
    ['2024-03-05T08:00:00Z','2024-03-05','DEFAULT','TRADING','BUY','FUND','MSCI World','IE00B4L5Y983','2.5','80','-200','1','0','EUR','','a1'],
    ['2024-04-05T08:00:00Z','2024-04-05','DEFAULT','TRADING','SELL','FUND','MSCI World','IE00B4L5Y983','1','82','82','1','0','EUR','','a2'],
    ['2024-05-05T08:00:00Z','2024-05-05','DEFAULT','TRADING','DIVIDEND','STOCK','Foo AG','DE0000000001','','','3.2','','0.5','EUR','','a3'],
    ['2024-06-01T08:00:00Z','2024-06-01','DEFAULT','CASH','CARD_TRANSACTION','','Bäcker','','','','-4.2','','','EUR','Brötchen','a4'],
  ];
  const t = await P.parseRows(tr);
  assert.strictEqual(t.profileId, 'trade_republic');
  assert.deepStrictEqual(t.events.map(e => [e.kind, e.quantity]), [['buy', 2.5], ['sell', -1], ['dividend', 0]]);
  assert.strictEqual(t.transactions.length, 1);
  assert.strictEqual(t.transactions[0].amount, -4.2);

  // Umbuchungen paaren (Giro -> TR-Verrechnung) und Depotübertrag TR -> DKB
  const pairs = P.pairTransfers([
    { id: 'a', account_id: 1, booking_date: '2024-03-02', amount: -200 },
    { id: 'b', account_id: 2, booking_date: '2024-03-04', amount: 200 },
    { id: 'c', account_id: 1, booking_date: '2024-03-05', amount: -3.5 },
  ]);
  assert.deepStrictEqual(pairs, [['a', 'b']]);
  const dp = P.pairDepotTransfers([
    { id: 'o', account_id: 'tr', isin: 'X', event_date: '2025-01-10', kind: 'transfer_out', quantity: -10.5 },
    { id: 'i', account_id: 'dkb', isin: 'X', event_date: '2025-01-17', kind: 'transfer_in', quantity: 10.5 },
  ]);
  assert.deepStrictEqual(dp, [['o', 'i']]);

  // --- Beleg-Suche & -Filter ---
  const docs = [
    {
      id: 'd1', posting_date: '2026-12-01',
      fin_merchants: { name: 'REWE Markt' },
      fin_document_items: [
        { account_id: '1010', amount: -49.90, description: 'REWE SAGT DANKE – Einkauf' },
        { account_id: '4510', amount: 49.90, description: 'Lebensmittel' }
      ]
    },
    {
      id: 'd2', posting_date: '2025-11-15',
      fin_merchants: null,
      fin_document_items: [
        { account_id: '1010', amount: 1200.00, description: 'Arbeitgeber GmbH – Gehalt November' },
        { account_id: '3000', amount: -1200.00, description: '' }
      ]
    },
    {
      id: 'd3', posting_date: '2026-06-10',
      fin_merchants: { name: 'Amazon' },
      fin_document_items: [
        { account_id: '2110', amount: -85.50, description: 'AMAZON EU – Bestellung 123' },
        { account_id: '4520', amount: 25.50, description: 'USB-Kabel' },
        { account_id: '4530', amount: 60.00, description: 'Kopfhörer' }
      ]
    }
  ];
  const findBank = d => d.fin_document_items[0];

  assert.strictEqual(P.filterDocuments(docs, {}, findBank).length, 3);
  assert.deepStrictEqual(P.filterDocuments(docs, { year: '2025' }, findBank).map(d => d.id), ['d2']);
  assert.deepStrictEqual(P.filterDocuments(docs, { year: ['2025', '2026'] }, findBank).map(d => d.id), ['d1', 'd2', 'd3']);
  assert.deepStrictEqual(P.filterDocuments(docs, { dateFrom: '2026-06-01', dateTo: '2026-12-01' }, findBank).map(d => d.id), ['d1', 'd3']);
  assert.deepStrictEqual(P.filterDocuments(docs, { dateFrom: '01.12.2026' }, findBank).map(d => d.id), ['d1']);
  assert.deepStrictEqual(P.filterDocuments(docs, { creditor: 'rewe' }, findBank).map(d => d.id), ['d1']);
  assert.deepStrictEqual(P.filterDocuments(docs, { creditor: 'arbeitgeber' }, findBank).map(d => d.id), ['d2']);
  assert.deepStrictEqual(P.filterDocuments(docs, { creditor: [] }, findBank).map(d => d.id), ['d1', 'd2', 'd3']);
  assert.deepStrictEqual(P.filterDocuments(docs, { creditor: ['REWE Markt'] }, findBank).map(d => d.id), ['d1']);
  assert.deepStrictEqual(P.filterDocuments(docs, { creditor: ['rewe markt', 'Amazon'] }, findBank).map(d => d.id), ['d1', 'd3']);
  assert.deepStrictEqual(P.filterDocuments(docs, { creditor: ['REWE'] }, findBank).map(d => d.id), []);
  assert.deepStrictEqual(P.filterDocuments(docs, { purpose: 'gehalt' }, findBank).map(d => d.id), ['d2']);
  assert.deepStrictEqual(P.filterDocuments(docs, { purpose: 'kopfhörer' }, findBank).map(d => d.id), ['d3']);
  assert.deepStrictEqual(P.filterDocuments(docs, { amount: '49,90' }, findBank).map(d => d.id), ['d1']);
  assert.deepStrictEqual(P.filterDocuments(docs, { amount: '-49,90' }, findBank).map(d => d.id), ['d1']);
  assert.deepStrictEqual(P.filterDocuments(docs, { amount: '+49,90' }, findBank).map(d => d.id), []);
  assert.deepStrictEqual(P.filterDocuments(docs, { amount: '25,50' }, findBank).map(d => d.id), ['d3']);
  assert.deepStrictEqual(P.filterDocuments(docs, { amount: '>100' }, findBank).map(d => d.id), ['d2']);
  assert.deepStrictEqual(P.filterDocuments(docs, { amount: '50-100' }, findBank).map(d => d.id), ['d3']);
  assert.deepStrictEqual(P.filterDocuments(docs, { account: '2110' }, findBank).map(d => d.id), ['d3']);
  assert.deepStrictEqual(P.filterDocuments(docs, { account: '1010' }, findBank).map(d => d.id), ['d1', 'd2']);
  assert.deepStrictEqual(P.filterDocuments(docs, { category: '4530' }, findBank).map(d => d.id), ['d3']);
  assert.deepStrictEqual(P.filterDocuments(docs, { category: '1010' }, findBank).map(d => d.id), []);
  assert.deepStrictEqual(P.filterDocuments(docs, { account: ['1010', '2110'] }, findBank).map(d => d.id), ['d1', 'd2', 'd3']);
  assert.deepStrictEqual(P.filterDocuments(docs, { account: ['2110'], accountExclude: true }, findBank).map(d => d.id), ['d1', 'd2']);
  assert.deepStrictEqual(P.filterDocuments(docs, { category: ['4510', '3000'] }, findBank).map(d => d.id), ['d1', 'd2']);
  assert.deepStrictEqual(P.filterDocuments(docs, { category: ['4530'], categoryExclude: true }, findBank).map(d => d.id), ['d1', 'd2']);
  assert.deepStrictEqual(P.filterDocuments(docs, { accountClass: 'expense', accountClassIds: new Set(['4510', '4530', '4990']) }, findBank).map(d => d.id), ['d1', 'd3']);
  assert.deepStrictEqual(P.filterDocuments(docs, { accountClass: 'income', accountClassIds: new Set(['3000']) }, findBank).map(d => d.id), ['d2']);
  assert.deepStrictEqual(P.filterDocuments(docs, { accountClass: 'asset', accountClassIds: new Set(['1010']) }, findBank).map(d => d.id), []);
  assert.deepStrictEqual(P.filterDocuments(docs, { accountClass: 'equity', accountClassIds: new Set() }, findBank).map(d => d.id), []);
  assert.deepStrictEqual(P.filterDocuments(docs, { accountClass: ['expense', 'income'], accountClassIds: new Set(['4510', '4530', '4990', '3000']) }, findBank).map(d => d.id), ['d1', 'd2', 'd3']);

  // --- Dublettenprüfung (Journal-Bestand) ---
  assert.strictEqual(P.shiftDate('2026-12-01', -2), '2026-11-29');
  assert.strictEqual(P.shiftDate('2026-12-01', 2), '2026-12-03');

  const dupDocs = [
    // Geklärter Beleg (behalten) + offener 4990-Beleg 1 Tag später (stornieren)
    {
      id: 'dup1', posting_date: '2026-12-01', status: 'cleared', raw_hash: 'h1',
      fin_document_items: [{ account_id: '1010', amount: -49.90 }, { account_id: '4510', amount: 49.90 }]
    },
    {
      id: 'dup2', posting_date: '2026-12-02', status: 'open', raw_hash: 'h2',
      fin_document_items: [{ account_id: '1010', amount: -49.91 }, { account_id: '4990', amount: 49.91 }]
    },
    // Stornierter Beleg -> ignorieren
    {
      id: 'dup_rev', posting_date: '2026-12-01', status: 'reversed',
      fin_document_items: [{ account_id: '1010', amount: -49.90 }, { account_id: '4990', amount: 49.90 }]
    },
    // Anderes Konto -> keine Dublette
    {
      id: 'other_acc', posting_date: '2026-12-01', status: 'open',
      fin_document_items: [{ account_id: '2110', amount: -49.90 }, { account_id: '4990', amount: 49.90 }]
    },
    // > 2 Tage auseinander -> keine Dublette
    {
      id: 'too_far', posting_date: '2026-12-05', status: 'open',
      fin_document_items: [{ account_id: '1010', amount: -49.90 }, { account_id: '4990', amount: 49.90 }]
    },
    // Umgekehrtes Vorzeichen -> keine Dublette
    {
      id: 'refund', posting_date: '2026-12-01', status: 'cleared',
      fin_document_items: [{ account_id: '1010', amount: 49.90 }, { account_id: '4510', amount: -49.90 }]
    }
  ];
  const groups = P.findDuplicateGroups(dupDocs, d => d.fin_document_items[0]);
  assert.strictEqual(groups.length, 1);
  assert.strictEqual(groups[0].account_id, '1010');
  assert.strictEqual(groups[0].keepId, 'dup1');
  assert.deepStrictEqual(groups[0].reverseIds, ['dup2']);

  // Beleg mit Kostenträger wird gegenüber gleichem Beleg ohne Kostenträger bevorzugt
  const coGroups = P.findDuplicateGroups([
    {
      id: 'no_co', posting_date: '2026-03-18', status: 'cleared',
      fin_document_items: [{ account_id: '1010', amount: -38.19 }, { account_id: '4420', amount: 38.19 }]
    },
    {
      id: 'with_co', posting_date: '2026-03-18', status: 'cleared',
      fin_document_items: [{ account_id: '1010', amount: -38.19 }, { account_id: '4420', amount: 38.19, cost_object_id: 'co1' }]
    }
  ], d => d.fin_document_items[0]);
  assert.strictEqual(coGroups.length, 1);
  assert.strictEqual(coGroups[0].keepId, 'with_co');

  // Unterschiedlicher Text bei gleichem Konto/Betrag/Datum -> keine Dublette (betraglicher Zufall)
  const diffTextGroups = P.findDuplicateGroups([
    {
      id: 'fuerte1', posting_date: '2026-11-16', status: 'cleared',
      fin_merchants: { name: 'HDX.GRANDES.PLAYAS/LA.OLIVA...CO' },
      fin_document_items: [
        { id: 'b1', account_id: '1010', amount: -6.40, description: 'Split-Buchung Bankseite' },
        { id: 'c1', account_id: '4100', amount: 6.40, description: 'VISA Debitkartenumsatz vom 13.11.2026' }
      ]
    },
    {
      id: 'fuerte2', posting_date: '2026-11-18', status: 'cleared',
      fin_merchants: { name: 'BAGUS/OLIVA..LA' },
      fin_document_items: [
        { id: 'b2', account_id: '1010', amount: -6.40, description: 'Split-Buchung Bankseite' },
        { id: 'c2', account_id: '4100', amount: 6.40, description: 'VISA Debitkartenumsatz vom 17.11.2026' }
      ]
    }
  ], d => d.fin_document_items[0]);
  assert.strictEqual(diffTextGroups.length, 0);

  // Gleiche Beleg-ID zweimal im Input (z. B. durch Paginierungs-Überlapp) -> keine Selbst-Dublette
  const selfDup = {
    id: 'same_id_1', posting_date: '2026-02-10', status: 'open',
    fin_merchants: { name: 'RAPANUI/CABA' },
    fin_document_items: [{ id: 'b1', account_id: '1010', amount: -7.50 }, { id: 'c1', account_id: '4990', amount: 7.50 }]
  };
  assert.strictEqual(P.findDuplicateGroups([selfDup, selfDup], d => d.fin_document_items[0]).length, 0);

  // --- Dublettenprüfung (CSV-Import-Vorabprüfung, 1-zu-1) ---
  const existingForImport = [
    { id: 'ex1', posting_date: '2026-12-01', account_id: '1010', amount: -3.50, counterparty: 'Bäcker', description: 'Kaffee', status: 'cleared' },
    { id: 'ex2', posting_date: '2026-12-02', account_id: '2110', amount: -19.99, counterparty: 'Netflix', description: 'Abo', status: 'cleared' },
    { id: 'ex3', posting_date: '2026-12-02', account_id: '1010', amount: -6.40, counterparty: 'REWE Markt', description: 'Einkauf', status: 'cleared' }
  ];
  const importCandidates = [
    { idx: 0, tx: { postingDate: '2026-12-02', amount: -3.50, counterparty: 'Bäckerei', purpose: 'Brötchen' } }, // "Bäcker" in "Bäckerei" -> Treffer
    { idx: 1, tx: { postingDate: '2026-12-02', amount: -3.50, counterparty: 'Bäckerei', purpose: 'Kaffee 2' } }, // 2. Kaffee am selben Tag -> kein 2. Partner in DB!
    { idx: 2, tx: { postingDate: '2026-12-02', amount: -19.99, counterparty: 'Netflix', purpose: 'Abo' } },      // anderes Konto (1010 vs 2110) -> kein Treffer
    { idx: 3, tx: { postingDate: '2026-12-02', amount: -6.40, counterparty: 'ALDI SÜD', purpose: 'Filiale 123' } } // gleicher Betrag/Datum, anderer Text -> kein Treffer
  ];
  const impMatches = P.findImportDuplicates(importCandidates, existingForImport, { bankAccountId: '1010' });
  assert.strictEqual(impMatches.length, 1);
  assert.strictEqual(impMatches[0].idx, 0);
  assert.strictEqual(impMatches[0].matchedDoc.id, 'ex1');

  // --- Transaktionsdatum aus Verwendungszweck extrahieren ---
  assert.strictEqual(P.extractPurposeDate('VISA Debitkartenumsatz vom 28.11.2026', '2026-12-01'), '2026-11-28');
  assert.strictEqual(P.extractPurposeDate('2026-11-28T14:23:10 REWE Markt', '2026-12-01'), '2026-11-28');
  assert.strictEqual(P.extractPurposeDate('EC-POS 28.11.26 14:23 Bäcker', '2026-12-01'), '2026-11-28');
  assert.strictEqual(P.extractPurposeDate('KAUFUMSATZ 28.11. 14.23 UHR', '2026-12-01'), '2026-11-28');
  assert.strictEqual(P.extractPurposeDate('KAUFUMSATZ 30.12. 18:10', '2026-01-03'), '2025-12-30');
  assert.strictEqual(P.extractPurposeDate('Abrechnung 01.11.2026 - 30.11.2026', '2026-12-02'), '2026-11-30');
  // Kein Fehlalarm bei Beträgen, zukünftigen Daten oder alten Vertragsdaten
  assert.strictEqual(P.extractPurposeDate('Betrag 12.05 EUR', '2026-12-01'), null);
  assert.strictEqual(P.extractPurposeDate('Vertrag vom 15.03.2020', '2026-12-01'), null);
  assert.strictEqual(P.extractPurposeDate('Fällig am 10.12.2026', '2026-12-01'), null);

  // effectiveDocDate + filterDocuments nutzen das extrahierte Transaktionsdatum
  const docWithPurposeDate = {
    id: 'ed1', posting_date: '2026-12-01', doc_date: '2026-12-01',
    fin_merchants: { name: 'REWE' },
    fin_document_items: [
      { id: 'b1', account_id: '1010', amount: -25.00, description: 'REWE – VISA Debitkartenumsatz vom 29.11.2026' },
      { id: 'c1', account_id: '4510', amount: 25.00, description: 'VISA Debitkartenumsatz vom 29.11.2026' }
    ]
  };
  assert.strictEqual(P.effectiveDocDate(docWithPurposeDate, docWithPurposeDate.fin_document_items[0]), '2026-11-29');
  assert.strictEqual(P.filterDocuments([docWithPurposeDate], { dateFrom: '2026-11-01', dateTo: '2026-11-30' }, d => d.fin_document_items[0]).length, 1);

  // expandAccountIds & Sammelkonto-Filter
  const testAccounts = [
    { id: '4300', name: 'Wohnen', parent_id: null },
    { id: '4310', name: 'Miete', parent_id: '4300' },
    { id: '4320', name: 'Strom', parent_id: '4300' },
    { id: '4510', name: 'Lebensmittel', parent_id: null }
  ];
  assert.deepStrictEqual([...P.expandAccountIds('4300', testAccounts)].sort(), ['4300', '4310', '4320']);
  assert.deepStrictEqual([...P.expandAccountIds('4510', testAccounts)], ['4510']);
  const docMiete = { id: 'm1', fin_document_items: [{ id: 'mb', account_id: '1010', amount: -800 }, { id: 'mc', account_id: '4310', amount: 800 }] };
  const docEssen = { id: 'e1', fin_document_items: [{ id: 'eb', account_id: '1010', amount: -50 }, { id: 'ec', account_id: '4510', amount: 50 }] };
  assert.deepStrictEqual(
    P.filterDocuments([docMiete, docEssen], { category: '4300', categoryIds: P.expandAccountIds('4300', testAccounts) }, d => d.fin_document_items[0]).map(d => d.id),
    ['m1']
  );

  // filterDocumentsByCostObjects: Kostenstelle, Innenauftrag, Profit Center getrennt
  const cos = [
    { id: 'cc-reisen', code: '5000-REISEN', type: 'COST_CENTER', parent_cost_object_id: null },
    { id: 'cc-wohnen', code: '1000-WOHNEN', type: 'COST_CENTER', parent_cost_object_id: null },
    { id: 'io-argentinien', code: '10001', type: 'INTERNAL_ORDER', parent_cost_object_id: 'cc-reisen' },
    { id: 'pc-beratung', code: 'PC-BERATUNG', type: 'PROFIT_CENTER', parent_cost_object_id: null }
  ];
  const isPay = id => id === '1010';
  const coDocs = [
    { id: 'd-cc', fin_document_items: [{ account_id: '1010', amount: -800 }, { account_id: '4310', amount: 800, cost_object_id: 'cc-wohnen' }] },
    { id: 'd-io', fin_document_items: [{ account_id: '1010', amount: -500 }, { account_id: '4540', amount: 500, cost_object_id: 'io-argentinien' }] },
    { id: 'd-pc', fin_document_items: [{ account_id: '1010', amount: 1200 }, { account_id: '3000', amount: -1200, cost_object_id: 'pc-beratung' }] },
    { id: 'd-none', fin_document_items: [{ account_id: '1010', amount: -20 }, { account_id: '4510', amount: 20, cost_object_id: null }] },
    { id: 'd-4990', fin_document_items: [{ account_id: '1010', amount: -15 }, { account_id: '4990', amount: 15, cost_object_id: null }] }
  ];
  assert.deepStrictEqual(P.filterDocumentsByCostObjects(coDocs, { costCenter: 'cc-reisen' }, cos, isPay).map(d => d.id), ['d-io']);
  assert.deepStrictEqual(P.filterDocumentsByCostObjects(coDocs, { costCenter: 'cc-wohnen' }, cos, isPay).map(d => d.id), ['d-cc']);
  assert.deepStrictEqual(P.filterDocumentsByCostObjects(coDocs, { internalOrder: 'io-argentinien' }, cos, isPay).map(d => d.id), ['d-io']);
  assert.deepStrictEqual(P.filterDocumentsByCostObjects(coDocs, { profitCenter: 'pc-beratung' }, cos, isPay).map(d => d.id), ['d-pc']);
  assert.deepStrictEqual(P.filterDocumentsByCostObjects(coDocs, { costCenter: 'cc-reisen', internalOrder: 'io-argentinien' }, cos, isPay).map(d => d.id), ['d-io']);
  assert.deepStrictEqual(P.filterDocumentsByCostObjects(coDocs, { costCenter: 'none' }, cos, isPay).map(d => d.id), ['d-pc', 'd-none']);
  assert.deepStrictEqual(P.filterDocumentsByCostObjects(coDocs, { internalOrder: 'none' }, cos, isPay).map(d => d.id), ['d-cc', 'd-pc', 'd-none']);
  assert.deepStrictEqual(P.filterDocumentsByCostObjects(coDocs, { profitCenter: 'none' }, cos, isPay).map(d => d.id), ['d-cc', 'd-io', 'd-none']);
  assert.deepStrictEqual(P.filterDocumentsByCostObjects(coDocs, { costCenter: ['cc-reisen', 'cc-wohnen'] }, cos, isPay).map(d => d.id), ['d-cc', 'd-io']);
  assert.deepStrictEqual(P.filterDocumentsByCostObjects(coDocs, { costCenter: ['cc-wohnen', 'none'] }, cos, isPay).map(d => d.id), ['d-cc', 'd-pc', 'd-none']);
  assert.deepStrictEqual(P.filterDocumentsByCostObjects(coDocs, { internalOrder: ['io-argentinien', 'none'] }, cos, isPay).map(d => d.id), ['d-cc', 'd-io', 'd-pc', 'd-none']);
  assert.deepStrictEqual(P.filterDocumentsByCostObjects(coDocs, { profitCenter: ['pc-beratung', 'none'] }, cos, isPay).map(d => d.id), ['d-cc', 'd-io', 'd-pc', 'd-none']);

  // --- Mehrstufige Journal-Gruppierung ---
  const grpCos = [
    { id: 'cc-reisen', code: '5000', name: 'Reisen', type: 'COST_CENTER', parent_cost_object_id: null },
    { id: 'io-arg', code: '10001', name: 'Argentinien', type: 'INTERNAL_ORDER', parent_cost_object_id: 'cc-reisen' },
    { id: 'pc-berat', code: 'PC1', name: 'Beratung', type: 'PROFIT_CENTER', parent_cost_object_id: null }
  ];
  const grpDocs = [
    {
      id: 'g1', posting_date: '2026-12-05', status: 'cleared',
      fin_merchants: { name: 'REWE' },
      fin_document_items: [
        { id: 'g1-b', account_id: '1010', amount: -50, description: 'REWE – Einkauf' },
        { id: 'g1-c', account_id: '4510', amount: 50, description: '' }
      ]
    },
    {
      id: 'g2', posting_date: '2026-12-01', status: 'cleared',
      fin_merchants: { name: 'Lufthansa' },
      fin_document_items: [
        { id: 'g2-b', account_id: '2110', amount: -300, description: 'Lufthansa – Flug' },
        { id: 'g2-c', account_id: '4540', amount: 300, description: '', cost_object_id: 'io-arg' }
      ]
    },
    {
      id: 'g3', posting_date: '2025-11-10', status: 'reversed',
      fin_merchants: { name: 'REWE' },
      fin_document_items: [
        { id: 'g3-b', account_id: '1010', amount: -25, description: 'REWE – Storno' },
        { id: 'g3-c', account_id: '4510', amount: 25, description: '' }
      ]
    },
    {
      id: 'g4', posting_date: '2026-12-02', status: 'cleared',
      fin_merchants: { name: 'Kunde AG' },
      fin_document_items: [
        { id: 'g4-b', account_id: '1010', amount: 1000, description: 'Kunde AG – Honorar' },
        { id: 'g4-c', account_id: '3000', amount: -1000, description: '', cost_object_id: 'pc-berat' }
      ]
    }
  ];
  const grpCtx = {
    findBankItem: d => (d.fin_document_items || []).find(i => i.account_id === '1010' || i.account_id === '2110'),
    getAccountName: id => ({ '1010': '1010 DKB Giro', '2110': '2110 DKB Visa', '3000': '3000 Einnahmen', '4510': '4510 Lebensmittel', '4540': '4540 Reisen' }[id] || id),
    isPaymentAccount: id => id === '1010' || id === '2110',
    costObjects: grpCos
  };

  assert.strictEqual(P.buildDocumentGroups(grpDocs, [], grpCtx), null);

  // 2-stufig: Jahr -> Konto (2026 vor 2025; in 2026: 1010 DKB Giro vor 2110 DKB Visa; Storno g3 zählt nicht in Summe)
  const tree2 = P.buildDocumentGroups(grpDocs, ['year', 'account'], grpCtx);
  assert.deepStrictEqual(tree2.map(n => [n.label, n.count, n.sum]), [
    ['2026', 3, 650],
    ['2025', 1, 0]
  ]);
  assert.deepStrictEqual(tree2[0].children.map(n => [n.label, n.count, n.sum, n.path]), [
    ['1010 DKB Giro', 2, 950, '2026\x001010'],
    ['2110 DKB Visa', 1, -300, '2026\x002110']
  ]);

  // 3-stufig: Kostenstelle -> Innenauftrag -> Geschäftspartner (leere Gruppen am Ende)
  const tree3 = P.buildDocumentGroups(grpDocs, ['costCenter', 'internalOrder', 'creditor'], grpCtx);
  assert.deepStrictEqual(tree3.map(n => n.label), ['5000 · Reisen', '(Ohne Kostenstelle)']);
  assert.strictEqual(tree3[0].children[0].label, '10001 · Argentinien');
  assert.strictEqual(tree3[0].children[0].children[0].label, 'Lufthansa');

  // Gruppierung nach Betrag (numerisch absteigend) & Status
  const treeAmt = P.buildDocumentGroups(grpDocs, ['amount'], grpCtx);
  assert.deepStrictEqual(treeAmt.map(n => n.sortValue), [1000, -25, -50, -300]);
  assert.strictEqual(treeAmt[0].label, '+1.000,00 €');
  const treeStatus = P.buildDocumentGroups(grpDocs, ['status'], grpCtx);
  assert.deepStrictEqual(treeStatus.map(n => [n.label, n.count]), [['Aktiv', 3], ['Storniert', 1]]);

  // Gruppierung nach Monat (absteigend YYYY-MM, Fallback 'Ohne Datum' bei leerem/ungültigem Datum, Summen konsistent)
  const monthDocs = [
    { id: 'm1', posting_date: '2026-11-06', status: 'cleared', fin_document_items: [{ id: 'mi1', account_id: '1010', amount: -45 }] },
    { id: 'm2', posting_date: '2026-09-30', status: 'cleared', fin_document_items: [{ id: 'mi2', account_id: '1010', amount: -72.58 }] },
    { id: 'm3', posting_date: '2026-09-07', status: 'cleared', fin_document_items: [{ id: 'mi3', account_id: '1010', amount: -45 }] },
    { id: 'm4', posting_date: '2026-09-01', status: 'reversed', fin_document_items: [{ id: 'mi4', account_id: '1010', amount: -999 }] },
    { id: 'm5', posting_date: '2026-10-06', status: 'cleared', fin_document_items: [{ id: 'mi5', account_id: '1010', amount: 100 }] },
    { id: 'm6', posting_date: '', status: 'cleared', fin_document_items: [{ id: 'mi6', account_id: '1010', amount: -10 }] },
    { id: 'm7', posting_date: '2026-13-01', status: 'cleared', fin_document_items: [{ id: 'mi7', account_id: '1010', amount: -5 }] }
  ];
  const monthTree = P.buildDocumentGroups(monthDocs, ['month'], grpCtx);
  assert.deepStrictEqual(monthTree.map(n => [n.key, n.label, n.count, n.activeCount, n.sum, n.inflow, n.outflow]), [
    ['2026-11', '2026-11', 1, 1, -45, 0, -45],
    ['2026-10', '2026-10', 1, 1, 100, 100, 0],
    ['2026-09', '2026-09', 3, 2, -117.58, 0, -117.58],
    ['__empty__', 'Ohne Datum', 2, 2, -15, 0, -15]
  ]);
  const monthSum = Math.round(monthTree.reduce((a, n) => a + n.sum, 0) * 100) / 100;
  const totalSum = P.summarizeDocuments(monthDocs, grpCtx.findBankItem);
  assert.strictEqual(monthSum, totalSum.sum);

  // Belegnotiz (notes) wird bei der Textsuche (purpose) mit durchsucht
  const noteDocs = [
    { id: 'n1', posting_date: '2026-12-01', notes: 'Weihnachtsgeschenk Mama', fin_document_items: [{ id: 'i1', account_id: '1010', amount: -25, description: 'PayPal' }] },
    { id: 'n2', posting_date: '2026-12-02', notes: null, fin_document_items: [{ id: 'i2', account_id: '1010', amount: -10, description: 'Bäcker' }] }
  ];
  const noteHits = P.filterDocuments(noteDocs, { purpose: 'weihnachtsgeschenk' }, d => d.fin_document_items[0]);
  assert.deepStrictEqual(noteHits.map(d => d.id), ['n1']);

  // summarizeDocuments + Gruppen-Einnahmen/Ausgaben (Stornos bleiben außen vor)
  assert.deepStrictEqual(P.summarizeDocuments(grpDocs, grpCtx.findBankItem), {
    count: 4,
    activeCount: 3,
    inflow: 1000,
    outflow: -350,
    sum: 650
  });
  assert.strictEqual(tree2[0].inflow, 1000);
  assert.strictEqual(tree2[0].outflow, -350);

  // --- Klärung 4990: isClearing4990Doc (Soll/Haben, String/Number, Stornos, fehlendes contra_account) ---
  assert.strictEqual(P.isClearing4990Doc(null), false);
  assert.strictEqual(P.isClearing4990Doc({
    id: 'c1', status: 'open',
    fin_document_items: [
      { account_id: '1010', amount: -42.50 },
      { account_id: '4990', amount: 42.50 }
    ]
  }), true, 'Soll-Buchung auf 4990 (String)');
  assert.strictEqual(P.isClearing4990Doc({
    id: 'c2', status: 'open',
    fin_document_items: [
      { account_id: '1010', amount: 15.00 },
      { account_id: 4990, amount: -15.00 }
    ]
  }), true, 'Haben-Buchung auf 4990 (Number)');
  assert.strictEqual(P.isClearing4990Doc({
    id: 'c3', status: 'cleared',
    fin_document_items: [
      { account_id: '1010', amount: -20 },
      { account_id: '4510', amount: 20 }
    ]
  }), false, 'Reguläre Buchung ohne 4990 und ohne contra_account');
  assert.strictEqual(P.isClearing4990Doc({
    id: 'c4', status: 'reversed',
    fin_document_items: [
      { account_id: '1010', amount: -10 },
      { account_id: ' 4990 ', amount: 10 }
    ]
  }), false, 'Storno-Beleg standardmäßig ausgeschlossen');
  assert.strictEqual(P.isClearing4990Doc({
    id: 'c4', status: 'reversed',
    fin_document_items: [
      { account_id: '1010', amount: -10 },
      { account_id: ' 4990 ', amount: 10 }
    ]
  }, { includeReversed: true }), true, 'Storno-Beleg mit includeReversed=true erkannt');
  assert.strictEqual(P.isClearing4990Doc({
    id: 'c5', status: 'open', contra_account: 4990,
    fin_document_items: [{ account_id: '1010', amount: -5 }]
  }), true, 'Fallback über contra_account erkannt');
  assert.strictEqual(P.isClearing4990Doc({
    id: 'c6', status: 'open', reversed_by_doc_id: 'rev-1',
    fin_document_items: [{ account_id: '1010', amount: -5 }, { account_id: '4990', amount: 5 }]
  }), false, 'Beleg mit reversed_by_doc_id wird trotz status=open ausgeschlossen');

  // --- KI-Filter-Helfer: isValidIsoDate, expandAccountIdList, minAmount/maxAmount/textQuery ---
  assert.strictEqual(P.isValidIsoDate('2026-12-19'), true);
  assert.strictEqual(P.isValidIsoDate('2026-02-28'), true);
  assert.strictEqual(P.isValidIsoDate('2026-02-31'), false);
  assert.strictEqual(P.isValidIsoDate('2026-13-01'), false);
  assert.strictEqual(P.isValidIsoDate('19.12.2026'), false);
  assert.strictEqual(P.isValidIsoDate(''), false);

  const testAccs = [
    { id: '4500', name: 'Freizeit', parent_id: null },
    { id: '4510', name: 'Urlaub', parent_id: '4500' },
    { id: '4520', name: 'Reisekosten', parent_id: '4500' },
    { id: '4521', name: 'Bahn', parent_id: '4520' },
    { id: '4310', name: 'Miete', parent_id: '4300' }
  ];
  const expOn = P.expandAccountIdList(['4500', '4520', '4310'], testAccs, { includeChildren: true });
  assert.deepStrictEqual(expOn.ids, ['4500', '4510', '4520', '4521', '4310']);
  assert.deepStrictEqual(expOn.expanded[0].root, '4500');
  assert.deepStrictEqual(expOn.expanded[0].children, ['4510', '4520', '4521']);
  const expOff = P.expandAccountIdList(['4500', '4500'], testAccs, { includeChildren: false });
  assert.deepStrictEqual(expOff.ids, ['4500']);
  assert.deepStrictEqual(expOff.expanded, []);

  const rangeDocs = [
    { id: 'r1', posting_date: '2026-10-01', fin_merchants: { name: 'Kino Cinemaxx' }, fin_document_items: [{ id: 'ri1', account_id: '1010', amount: -25, description: 'Tickets' }] },
    { id: 'r2', posting_date: '2026-10-02', fin_merchants: { name: 'Hotel Adlon' }, fin_document_items: [{ id: 'ri2', account_id: '1010', amount: -180, description: '2 Nächte' }] },
    { id: 'r3', posting_date: '2026-10-03', fin_merchants: { name: 'Bäcker' }, fin_document_items: [{ id: 'ri3', account_id: '1010', amount: -4.5, description: 'Brötchen' }] }
  ];
  assert.deepStrictEqual(
    P.filterDocuments(rangeDocs, { minAmount: 10, maxAmount: 100 }, d => d.fin_document_items[0]).map(d => d.id),
    ['r1']
  );
  assert.deepStrictEqual(
    P.filterDocuments(rangeDocs, { textQuery: 'adlon' }, d => d.fin_document_items[0]).map(d => d.id),
    ['r2']
  );

  // --- Belegnummern (BELNR), DOC_TYPE_CONFIG, Multi-Select & priorisierte Suche ---
  assert.deepStrictEqual(P.DOC_TYPE_KEYS, ['BK', 'RE', 'ST', 'MA', 'AB', 'UM', 'SV']);
  assert.strictEqual(P.resolveDocType('BK-1042'), 'BK');
  assert.strictEqual(P.resolveDocType('RE-2026-0042'), 'RE');
  assert.strictEqual(P.resolveDocType('ST-99'), 'ST');
  assert.strictEqual(P.resolveDocType('MA-7'), 'MA');
  assert.strictEqual(P.resolveDocType('AB-12'), 'AB');
  assert.strictEqual(P.resolveDocType('UM-300'), 'UM');
  assert.strictEqual(P.resolveDocType('1042'), 'DEFAULT');
  assert.strictEqual(P.resolveDocType('XX-1042'), 'DEFAULT');
  assert.strictEqual(P.resolveDocType({ status: 'reversed', source: 'bank_import' }), 'ST');
  assert.strictEqual(P.resolveDocType({ source: 'ember_receipt' }), 'RE');
  assert.strictEqual(P.resolveDocType({ source: 'manual' }), 'MA');
  assert.strictEqual(P.resolveDocType({ source: 'bank_import' }), 'BK');
  assert.strictEqual(P.resolveDocType({ source: 'transfer' }), 'UM');
  assert.strictEqual(P.resolveDocType({ source: 'fin_assets' }), 'AB');
  assert.deepStrictEqual(P.getDocBadgeParts('RE-1042'), { prefix: 'RE', sep: '-', number: '1042', raw: 'RE-1042' });
  assert.deepStrictEqual(P.getDocBadgeParts('1042'), { prefix: '', sep: '', number: '1042', raw: '1042' });
  assert.ok(P.getDocBadgeClasses('BK-1042').includes('bg-blue-50'));
  assert.ok(P.getDocBadgeClasses('RE-1042').includes('bg-emerald-50'));
  assert.ok(P.getDocBadgeClasses('ST-1042').includes('bg-rose-50'));
  assert.ok(P.getDocBadgeClasses('MA-1042').includes('bg-slate-100'));
  assert.ok(P.getDocBadgeClasses('AB-1042').includes('bg-amber-50'));
  assert.ok(P.getDocBadgeClasses('UM-1042').includes('bg-violet-50'));
  assert.ok(P.getDocBadgeClasses('1042').includes('border-slate-200'));
  assert.strictEqual(P.getDocNumber({ doc_number: 'BK-1042' }), 'BK-1042');
  assert.strictEqual(P.getDocNumber({ document_key: 'ember:abc-123' }), '');
  assert.strictEqual(P.getDocNumber({ document_key: 'a'.repeat(64) }), '');
  assert.strictEqual(P.getDocNumber({ document_key: 'RE-1042' }), 'RE-1042');

  const belnrDocs = [
    { id: 'b1', doc_number: 'BK-1042', source: 'bank_import', posting_date: '2026-10-01', fin_merchants: { name: 'DKB' }, fin_document_items: [{ id: 'bi1', account_id: '1010', amount: -20, description: 'A' }] },
    { id: 'b2', doc_number: 'RE-1042', source: 'ember_receipt', posting_date: '2026-10-02', fin_merchants: { name: 'REWE' }, fin_document_items: [{ id: 'bi2', account_id: '1010', amount: -35, description: 'B' }] },
    { id: 'b3', doc_number: 'ST-2001', status: 'reversed', posting_date: '2026-10-03', fin_merchants: { name: 'Storno' }, fin_document_items: [{ id: 'bi3', account_id: '1010', amount: 20, description: 'C' }] },
    { id: 'b4', source: 'bank_import', posting_date: '2026-10-04', fin_merchants: { name: 'Altbestand' }, fin_document_items: [{ id: 'bi4', account_id: '1010', amount: -10, description: 'Ohne BELNR' }] }
  ];
  assert.deepStrictEqual(
    P.filterDocuments(belnrDocs, { docTypes: new Set(['BK', 'RE']) }, d => d.fin_document_items[0]).map(d => d.id),
    ['b1', 'b2'],
    'Multi-Select verknüpft Belegarten per ODER und blendet Belege ohne Belegnummer aus'
  );
  assert.deepStrictEqual(
    P.filterDocuments(belnrDocs, { docTypes: new Set(['BK', 'RE']), textQuery: 'rewe' }, d => d.fin_document_items[0]).map(d => d.id),
    ['b2'],
    'Multi-Select + Textsuche wirkt nach außen per UND'
  );
  assert.deepStrictEqual(
    P.filterDocuments(belnrDocs, { textQuery: '#1042' }, d => d.fin_document_items[0]).map(d => d.id),
    ['b1', 'b2']
  );
  assert.deepStrictEqual(
    P.filterDocuments(belnrDocs, { textQuery: '#RE-1042' }, d => d.fin_document_items[0]).map(d => d.id),
    ['b2']
  );
  assert.deepStrictEqual(
    P.filterDocuments(belnrDocs, { textQuery: '#ST' }, d => d.fin_document_items[0]).map(d => d.id),
    ['b3'],
    'Suche mit #ST liefert ausschließlich Storno-Belege'
  );
  assert.ok(P.scoreDocNumberMatch(belnrDocs[2], 'ST') > P.scoreDocNumberMatch(belnrDocs[3], 'ST'));
  assert.deepStrictEqual(
    P.filterDocuments(belnrDocs, { docTypes: new Set() }, d => d.fin_document_items[0]).map(d => d.id),
    ['b1', 'b2', 'b3', 'b4'],
    'Leeres Set (Alle) zeigt auch Belege ohne Belegnummer'
  );
  assert.ok(P.scoreDocNumberMatch(belnrDocs[1], '#RE-1042') > P.scoreDocNumberMatch(belnrDocs[0], '#RE-1042'));
  assert.ok(P.scoreDocNumberMatch(belnrDocs[0], '1042') > 0);
  assert.strictEqual(P.scoreDocNumberMatch(belnrDocs[3], '#1042'), 0);

  // --- Line-Item-Sicht (Einzelposten-Modus) & Positions-Summierung ---
  const splitDocs = [
    {
      id: 'bk-0853',
      doc_number: 'BK-2024-0853',
      posting_date: '2024-08-20',
      status: 'cleared',
      fin_merchants: { name: 'Erstattung' },
      fin_document_items: [
        { id: 'b853-bank', line_no: 0, account_id: '1010', amount: 124.20, description: 'Erstattung – Anteilig' },
        { id: 'b853-1310', line_no: 1, account_id: '1310', amount: -120.00, description: 'Forderung Ausgleich' },
        { id: 'b853-sonst', line_no: 2, account_id: '3900', amount: -4.20, description: 'Sonstiges' }
      ]
    },
    {
      id: 'bk-0110',
      doc_number: 'BK-2024-0110',
      posting_date: '2024-08-10',
      status: 'cleared',
      fin_merchants: { name: 'Ticketshop' },
      fin_document_items: [
        { id: 'b110-bank', line_no: 0, account_id: '1010', amount: -159.75, description: 'Ticketshop – 3 Tickets' },
        { id: 'b110-4570', line_no: 1, account_id: '4570', amount: 53.25, description: 'Eigenanteil', cost_object_id: 'cc1' },
        { id: 'b110-1310', line_no: 2, account_id: '1310', amount: 106.50, description: 'Auslage Freunde' }
      ]
    }
  ];
  const findSplitBank = d => d.fin_document_items.find(i => i.account_id === '1010') || d.fin_document_items[0];
  const costObjs = [{ id: 'cc1', code: 'KST-1', name: 'Freizeit', type: 'COST_CENTER' }];

  assert.strictEqual(P.hasPositionLevelFilter({}), false);
  assert.strictEqual(P.hasPositionLevelFilter({ category: [] }), false);
  assert.strictEqual(P.hasPositionLevelFilter({ category: ['1310'] }), true);
  assert.strictEqual(P.hasPositionLevelFilter({ costCenter: ['cc1'] }), true);
  assert.strictEqual(P.hasPositionLevelFilter({ internalOrder: ['io1'] }), true);
  assert.strictEqual(P.hasPositionLevelFilter({ profitCenter: ['pc1'] }), true);

  // Akzeptanzkriterium: Filter Gegenkonto = 1310
  const lines1310 = P.expandDocumentLines(splitDocs, { category: ['1310'] }, {
    findBankItem: findSplitBank,
    costObjects: costObjs,
    isPaymentAccount: id => id === '1010'
  });
  assert.strictEqual(lines1310.length, 2);
  assert.strictEqual(lines1310[0].doc.doc_number, 'BK-2024-0853');
  assert.strictEqual(lines1310[0].lineAmount, 120.00);
  assert.strictEqual(lines1310[0].totalDocAmount, 124.20);
  assert.strictEqual(lines1310[0].isSplit, true);
  assert.strictEqual(lines1310[1].doc.doc_number, 'BK-2024-0110');
  assert.strictEqual(lines1310[1].lineAmount, -106.50);
  assert.strictEqual(lines1310[1].totalDocAmount, -159.75);
  assert.strictEqual(lines1310[1].isSplit, true);

  const sum1310 = P.summarizeLines(lines1310);
  assert.deepStrictEqual(sum1310, {
    count: 2,
    activeCount: 2,
    docCount: 2,
    activeDocCount: 2,
    inflow: 120.00,
    outflow: -106.50,
    sum: 13.50
  });

  // Alle Positionen ohne Filter
  const allLines = P.expandDocumentLines(splitDocs, {}, {
    findBankItem: findSplitBank,
    costObjects: costObjs,
    isPaymentAccount: id => id === '1010'
  });
  assert.strictEqual(allLines.length, 4);
  const allSum = P.summarizeLines(allLines);
  assert.strictEqual(allSum.activeCount, 4);
  assert.strictEqual(allSum.activeDocCount, 2);
  assert.strictEqual(allSum.sum, -35.55);

  // Filter Kostenstelle = cc1
  const linesCc1 = P.expandDocumentLines(splitDocs, { costCenter: ['cc1'] }, {
    findBankItem: findSplitBank,
    costObjects: costObjs,
    isPaymentAccount: id => id === '1010'
  });
  assert.strictEqual(linesCc1.length, 1);
  assert.strictEqual(linesCc1[0].item.account_id, '4570');
  assert.strictEqual(linesCc1[0].lineAmount, -53.25);

  // Gruppierung nach Gegenkonto auf Positionsebene
  const lineGroups = P.buildLineGroups(allLines, ['category'], {
    findBankItem: findSplitBank,
    getAccountName: id => id,
    costObjects: costObjs
  });
  assert.strictEqual(lineGroups.length, 3);
  const grp1310 = lineGroups.find(g => g.key === '1310');
  assert.strictEqual(grp1310.count, 2);
  assert.strictEqual(grp1310.sum, 13.50);

  // Einheitlicher Sachkonten-Filter (Konto ODER Gegenkonto) inkl. Vorzeichen-Drehung
  const ledgerDocs = [
    ...splitDocs,
    {
      id: 'd-ma1',
      doc_number: 'MA-2024-0001',
      posting_date: '2024-06-15',
      status: 'cleared',
      source: 'manual',
      fin_document_items: [
        { id: 'ma1-a', account_id: '1310', amount: 13.50, description: 'Forderung Korrektur' },
        { id: 'ma1-b', account_id: '3900', amount: -13.50, description: 'Sonstige Einnahmen' }
      ]
    }
  ];
  const ledgerFilter = { category: ['1310'], categoryAnySide: true };
  // filterDocuments findet alle 3 Belege (auch MA-2024-0001 mit 1310 als Konto)
  const matchedLedgerDocs = P.filterDocuments(ledgerDocs, ledgerFilter, findSplitBank);
  assert.deepStrictEqual(
    matchedLedgerDocs.map(d => d.doc_number).sort(),
    ['BK-2024-0110', 'BK-2024-0853', 'MA-2024-0001']
  );

  // Positions-Sicht inkl. Vorzeichen-Normierung aus Sicht von 1310
  const ledgerLines1310 = P.expandDocumentLines(matchedLedgerDocs, ledgerFilter, {
    findBankItem: findSplitBank,
    costObjects: costObjs,
    isPaymentAccount: id => id === '1010'
  });
  assert.strictEqual(ledgerLines1310.length, 3);
  const byDoc = new Map(ledgerLines1310.map(l => [l.doc.doc_number, l]));
  assert.strictEqual(byDoc.get('BK-2024-0110').lineAmount, 106.50);
  assert.strictEqual(byDoc.get('BK-2024-0110').signNormalized, true);
  assert.strictEqual(byDoc.get('BK-2024-0110').matchedSide, 'counter');
  assert.strictEqual(byDoc.get('BK-2024-0853').lineAmount, -120.00);
  assert.strictEqual(byDoc.get('BK-2024-0853').signNormalized, true);
  assert.strictEqual(byDoc.get('BK-2024-0853').matchedSide, 'counter');
  assert.strictEqual(byDoc.get('MA-2024-0001').lineAmount, 13.50);
  assert.strictEqual(byDoc.get('MA-2024-0001').signNormalized, false);
  assert.strictEqual(byDoc.get('MA-2024-0001').matchedSide, 'account');

  const ledgerSum1310 = P.summarizeLines(ledgerLines1310);
  assert.deepStrictEqual(ledgerSum1310, {
    count: 3,
    activeCount: 3,
    docCount: 3,
    activeDocCount: 3,
    inflow: 120.00,
    outflow: -120.00,
    sum: 0
  });

  // Exklusions-Modus mit categoryAnySide: schließt Belege/Zeilen mit 1310 auf beiden Seiten aus
  const exclDocs = P.filterDocuments(ledgerDocs, { category: ['1310'], categoryAnySide: true, categoryExclude: true }, findSplitBank);
  assert.strictEqual(exclDocs.length, 0);

  // Gleiches Verhalten über den Konto-Filter in der Positions-Sicht (accountAnySide: true)
  const accLedgerFilter = { account: ['1310'], accountAnySide: true };
  const accMatchedDocs = P.filterDocuments(ledgerDocs, accLedgerFilter, findSplitBank);
  assert.deepStrictEqual(
    accMatchedDocs.map(d => d.doc_number).sort(),
    ['BK-2024-0110', 'BK-2024-0853', 'MA-2024-0001']
  );
  const accLedgerLines = P.expandDocumentLines(accMatchedDocs, accLedgerFilter, {
    findBankItem: findSplitBank,
    costObjects: costObjs,
    isPaymentAccount: id => id === '1010'
  });
  assert.strictEqual(accLedgerLines.length, 3);
  assert.deepStrictEqual(P.summarizeLines(accLedgerLines), {
    count: 3,
    activeCount: 3,
    docCount: 3,
    activeDocCount: 3,
    inflow: 120.00,
    outflow: -120.00,
    sum: 0
  });


  // Soll/Haben-Filter (dcSide) in Sachkontosicht
  const debitFilter = { category: ['1310'], categoryAnySide: true, dcSide: 'debit' };
  const debitDocs = P.filterDocuments(ledgerDocs, debitFilter, findSplitBank);
  const debitLines = P.expandDocumentLines(debitDocs, debitFilter, {
    findBankItem: findSplitBank, costObjects: costObjs, isPaymentAccount: id => id === '1010'
  });
  assert.strictEqual(debitLines.length, 2);
  assert.strictEqual(P.summarizeLines(debitLines).sum, 120.00);
  assert.deepStrictEqual(debitLines.map(l => l.doc.doc_number).sort(), ['BK-2024-0110', 'MA-2024-0001']);

  const creditFilter = { category: ['1310'], categoryAnySide: true, dcSide: 'credit' };
  const creditDocs = P.filterDocuments(ledgerDocs, creditFilter, findSplitBank);
  const creditLines = P.expandDocumentLines(creditDocs, creditFilter, {
    findBankItem: findSplitBank, costObjects: costObjs, isPaymentAccount: id => id === '1010'
  });
  assert.strictEqual(creditLines.length, 1);
  assert.strictEqual(P.summarizeLines(creditLines).sum, -120.00);
  assert.strictEqual(creditLines[0].doc.doc_number, 'BK-2024-0853');

  // Gruppierung nach Soll / Haben (Soll immer vor Haben)
  const sideLineGroups = P.buildLineGroups(accLedgerLines, ['side'], { findBankItem: findSplitBank });
  assert.deepStrictEqual(sideLineGroups.map(g => g.label), ['Soll', 'Haben']);
  assert.strictEqual(sideLineGroups[0].count, 2);
  assert.strictEqual(sideLineGroups[0].sum, 120.00);
  assert.strictEqual(sideLineGroups[1].count, 1);
  assert.strictEqual(sideLineGroups[1].sum, -120.00);

  const sideDocGroups = P.buildDocumentGroups(ledgerDocs, ['side'], { findBankItem: findSplitBank });
  assert.deepStrictEqual(sideDocGroups.map(g => g.label), ['Soll', 'Haben']);
  assert.strictEqual(sideDocGroups[0].count + sideDocGroups[1].count, ledgerDocs.length);

  console.log('alle Tests ok');
})().catch(e => { console.error(e); process.exit(1); });
