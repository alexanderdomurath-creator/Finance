import assert from 'node:assert/strict';
import { BankImporter, HASH_CHUNK_SIZE, BANK_PROFILES, TR_ACCOUNTS, resolveTrRouting, formatTrFeeTaxNote, detectBankProfileFromText, normalizeHashText, buildImportBaseKey, computeImportHashes } from '../importer.js';

// 1. Auto-Erkennung deutscher und englischer PayPal-CSVs
const deHeader = '"Datum","Uhrzeit","Zeitzone","Name","Typ","Status","Währung","Brutto","Gebühr","Netto","Transaktionscode","Zugehöriger Transaktionscode","Auswirkung auf Guthaben"';
assert.deepEqual(detectBankProfileFromText('\uFEFF' + deHeader + '\n'), {
  profileKey: 'paypal_csv',
  headerLineIndex: 0,
  delimiter: ','
});

const enHeader = 'Date;Time;Time Zone;Name;Type;Status;Currency;Gross;Fee;Net;Transaction ID;Balance Impact';
assert.deepEqual(detectBankProfileFromText(enHeader + '\n'), {
  profileKey: 'paypal_csv',
  headerLineIndex: 0,
  delimiter: ';'
});

// 2. mapRow: Standard-Zahlung (DE)
const pp = BANK_PROFILES.paypal_csv;
assert.equal(pp.accountId, '1120');

const tx1 = pp.mapRow({
  Datum: '24.03.2026',
  Name: 'Judith Staemmler',
  Typ: 'Geld gesendet',
  Status: 'Abgeschlossen',
  'Währung': 'EUR',
  Brutto: '-5,00',
  Netto: '-5,00',
  Transaktionscode: '9VU2229299714435W',
  Hinweis: 'mensa',
  'Auswirkung auf Guthaben': 'Abbuchung'
});
assert.deepEqual(tx1, {
  docDate: '2026-03-24',
  postingDate: '2026-03-24',
  amount: -5,
  counterparty: 'Judith Staemmler',
  purpose: 'mensa · Geld gesendet',
  ref: 'pp:9VU2229299714435W'
});

// 3. mapRow: EN-Format mit Punkt-Dezimaltrenner & MM/DD/YYYY
const tx2 = pp.mapRow({
  Date: '03/24/2026',
  Name: 'Spotify AB',
  Type: 'Subscription Payment',
  Status: 'Completed',
  Currency: 'EUR',
  Gross: '-1,234.56',
  Net: '-1,234.56',
  'Transaction ID': 'ABC123',
  'Balance Impact': 'Debit'
});
assert.equal(tx2.postingDate, '2026-03-24');
assert.equal(tx2.amount, -1234.56);
assert.equal(tx2.ref, 'pp:ABC123');

// 4. mapRow: Bankeinzug / Auszahlung bleiben erhalten (für Umbuchungs-Abgleich)
const deposit = pp.mapRow({
  Datum: '24.03.2026',
  Name: 'Bankkonto',
  Typ: 'Bankgutschrift auf PayPal-Konto',
  Status: 'Abgeschlossen',
  'Währung': 'EUR',
  Netto: '20,00',
  Transaktionscode: 'DEP1',
  'Auswirkung auf Guthaben': 'Gutschrift'
});
assert.equal(deposit.amount, 20);

// 5. mapRow: Auswirkung auf Guthaben = Keine / Memo, Fremdwährung, Ausstehend, Autorisierung werden ignoriert
assert.equal(pp.mapRow({ Datum: '24.03.2026', Status: 'Abgeschlossen', 'Währung': 'EUR', Netto: '-10,00', 'Auswirkung auf Guthaben': 'Keine' }), null);
assert.equal(pp.mapRow({ Datum: '24.03.2026', Status: 'Abgeschlossen', 'Währung': 'USD', Netto: '-10.00' }), null);
assert.equal(pp.mapRow({ Datum: '24.03.2026', Status: 'Ausstehend', 'Währung': 'EUR', Netto: '-10,00' }), null);
assert.equal(pp.mapRow({ Datum: '24.03.2026', Status: 'Abgeschlossen', Typ: 'Autorisierung', 'Währung': 'EUR', Netto: '-10,00' }), null);

// 6. Normalisierung & baseKey für DKB-Umsätze
assert.equal(normalizeHashText('  Bäckerei   Müller  \t GmbH '), 'bäckerei müller gmbh');
const dkbRowA = { docDate: '2026-12-10', postingDate: '2026-12-10', amount: -4.5, counterparty: '  Bäckerei   Schmidt ', purpose: 'Brötchen  ' };
const dkbRowB = { docDate: '2026-12-10', postingDate: '2026-12-10', amount: -4.5, counterparty: 'bäckerei schmidt', purpose: 'brötchen' };
assert.equal(buildImportBaseKey(dkbRowA, '1010'), '1010|2026-12-10|-450|bäckerei schmidt|brötchen');
assert.equal(buildImportBaseKey(dkbRowA, '1010'), buildImportBaseKey(dkbRowB, '1010'));

// 7. Occurrence-Counter: Zwei identische legitime Buchungen am selben Tag erhalten occ:1 und occ:2
const dupBatch1 = await computeImportHashes([dkbRowA, dkbRowB], '1010');
assert.equal(dupBatch1[0].occurrence, 1);
assert.equal(dupBatch1[1].occurrence, 2);
assert.notEqual(dupBatch1[0].importHash, dupBatch1[1].importHash);
assert.equal(dupBatch1[0].importHash, dupBatch1[0].rawHash);

// 8. Überlappender Zeitraum: CSV 2 mit zusätzlichem anderen Tag & umgekehrter Reihenfolge erzeugt identische Hashes
const otherDay = { docDate: '2026-12-11', postingDate: '2026-12-11', amount: -12.0, counterparty: 'REWE', purpose: 'Einkauf' };
const dupBatch2 = await computeImportHashes([otherDay, dkbRowB, dkbRowA], '1010');
const b1Hashes = new Set(dupBatch1.map(x => x.importHash));
assert.equal(dupBatch2.filter(x => b1Hashes.has(x.importHash)).length, 2); // beide Bäckerei-Buchungen erkannt
assert.equal(dupBatch2.filter(x => !b1Hashes.has(x.importHash)).length, 1); // nur REWE neu

// 9. Deterministische Sortierung mit optionalem refHint (Kundenreferenz / Mandatsreferenz)
const ref1 = { docDate: '2026-12-10', postingDate: '2026-12-10', amount: -4.5, counterparty: 'Bäckerei', purpose: 'Kaffee', refHint: 'ref-a' };
const ref2 = { docDate: '2026-12-10', postingDate: '2026-12-10', amount: -4.5, counterparty: 'Bäckerei', purpose: 'Kaffee', refHint: 'ref-b' };
const orderFwd = await computeImportHashes([ref1, ref2], '1010');
const orderRev = await computeImportHashes([ref2, ref1], '1010');
assert.equal(orderFwd[0].importHash, orderRev[1].importHash); // ref-a immer occ:1
assert.equal(orderFwd[1].importHash, orderRev[0].importHash); // ref-b immer occ:2

// 10. PayPal-Hash nutzt Transaktionscode mit Quelle 'paypal', ohne Code greift Occurrence-Counter als Fallback
const ppWithCode = await computeImportHashes([
  { docDate: '2026-12-10', postingDate: '2026-12-10', amount: -15.0, counterparty: 'Shop', purpose: 'Order', ref: 'pp:TXN123' },
  { docDate: '2026-12-10', postingDate: '2026-12-10', amount: -15.0, counterparty: 'Shop', purpose: 'Order', ref: 'pp:TXN123' }
], '1120');
assert.equal(ppWithCode[0].baseKey, 'paypal|txn123');
assert.equal(ppWithCode[0].importHash, ppWithCode[1].importHash); // gleicher Transaktionscode = Duplikat

const ppNoCode = await computeImportHashes([
  { docDate: '2026-12-10', postingDate: '2026-12-10', amount: -5.0, counterparty: 'Kiosk', purpose: 'Snack', ref: null },
  { docDate: '2026-12-10', postingDate: '2026-12-10', amount: -5.0, counterparty: 'Kiosk', purpose: 'Snack', ref: null }
], '1120');
assert.equal(ppNoCode[0].occurrence, 1);
assert.equal(ppNoCode[1].occurrence, 2);
assert.notEqual(ppNoCode[0].importHash, ppNoCode[1].importHash);

// 11. fetchExistingHashes: leere / ungültige Liste -> sofort leeres Set ohne Supabase-Request
{
  let calls = 0;
  const sb = {
    from() { calls++; throw new Error('Darf nicht aufgerufen werden'); }
  };
  const importer = new BankImporter(sb, {});
  const emptyRes = await importer.fetchExistingHashes([]);
  assert.equal(emptyRes.size, 0);
  const invalidRes = await importer.fetchExistingHashes([
    { rawHash: '' },
    { rawHash: '   ' },
    { rawHash: null },
    { rawHash: 123 },
    {}
  ]);
  assert.equal(invalidRes.size, 0);
  assert.equal(calls, 0);
}

// 12. fetchExistingHashes: wenige Zeilen -> 1 deduplizierter .in()-Request
{
  const captured = [];
  const sb = {
    from(table) {
      assert.equal(table, 'fin_documents');
      return {
        select(cols) {
          assert.equal(cols, 'raw_hash');
          return {
            async in(col, values) {
              assert.equal(col, 'raw_hash');
              captured.push(values);
              return { data: values.filter(v => v === 'h2').map(raw_hash => ({ raw_hash })), error: null };
            }
          };
        }
      };
    }
  };
  const importer = new BankImporter(sb, {});
  const res = await importer.fetchExistingHashes([
    { rawHash: 'h1' },
    { rawHash: ' h2 ' },
    { rawHash: 'h2' },
    { rawHash: '' },
    { rawHash: 'h3' }
  ]);
  assert.equal(captured.length, 1);
  assert.deepEqual(captured[0], ['h1', 'h2', 'h3']);
  assert.deepEqual([...res], ['h2']);
}

// 13. fetchExistingHashes: > 200 Zeilen -> Chunking & Treffer jenseits der ersten 1.000 Zeilen
{
  assert.equal(HASH_CHUNK_SIZE, 200);
  const allDbRows = Array.from({ length: 3500 }, (_, i) => `db-hash-${i}`);
  const dbSet = new Set(allDbRows);
  const chunkSizes = [];
  const sb = {
    from(table) {
      assert.equal(table, 'fin_documents');
      return {
        select(cols) {
          assert.equal(cols, 'raw_hash');
          return {
            async in(col, values) {
              assert.equal(col, 'raw_hash');
              chunkSizes.push(values.length);
              const hits = values.filter(v => dbSet.has(v)).map(raw_hash => ({ raw_hash }));
              return { data: hits, error: null };
            }
          };
        }
      };
    }
  };
  const importer = new BankImporter(sb, {});
  const candidates = Array.from({ length: 450 }, (_, i) => ({
    rawHash: i === 10 ? 'db-hash-1200' : i === 440 ? 'db-hash-3499' : `new-hash-${i}`
  }));
  const res = await importer.fetchExistingHashes(candidates);
  assert.deepEqual(chunkSizes, [200, 200, 50]);
  assert.equal(res.size, 2);
  assert.equal(res.has('db-hash-1200'), true);
  assert.equal(res.has('db-hash-3499'), true);
}

// 14. fetchExistingHashes: Supabase-Fehler im Chunk wird sauber geworfen
{
  let attempt = 0;
  const sb = {
    from() {
      return {
        select() {
          return {
            async in(_col, values) {
              attempt++;
              if (values.includes('h200')) {
                return { data: null, error: { message: 'PostgREST timeout' } };
              }
              return { data: [], error: null };
            }
          };
        }
      };
    }
  };
  const importer = new BankImporter(sb, {});
  const candidates = Array.from({ length: 205 }, (_, i) => ({ rawHash: `h${i}` }));
  await assert.rejects(
    () => importer.fetchExistingHashes(candidates),
    /Duplikat-Vorabprüfung fehlgeschlagen \(Chunk 2\/2\): PostgREST timeout/
  );
  assert.ok(attempt >= 2);
}

// 15. Trade Republic Multi-Konto-Profil: Konstanten & resolveTrRouting
assert.equal(BANK_PROFILES.tr_csv.multiAccount, true);
assert.equal(BANK_PROFILES.tr_csv.accountId, TR_ACCOUNTS.CASH);
assert.equal(TR_ACCOUNTS.CASH, '1030');
assert.equal(TR_ACCOUNTS.DEPOT, '1110');
assert.equal(TR_ACCOUNTS.DELIVERY_COUNTER, '1120');

assert.deepEqual(resolveTrRouting({ category: 'CASH', type: 'CUSTOMER_INPAYMENT', amount: 500 }), {
  category: 'CASH',
  bookingKind: 'cash',
  targetBankAccountId: '1030',
  counterAccountId: null,
  isTransfer: false,
  requiresReview: false,
  routeLabel: '1030'
});

assert.deepEqual(resolveTrRouting({ category: 'TRADING', type: 'BUY', amount: -250 }), {
  category: 'TRADING',
  bookingKind: 'trading',
  targetBankAccountId: '1030',
  counterAccountId: '1110',
  isTransfer: true,
  requiresReview: false,
  routeLabel: '1030 → 1110'
});

assert.deepEqual(resolveTrRouting({ category: 'TRADING', type: 'SELL', amount: 300 }), {
  category: 'TRADING',
  bookingKind: 'trading',
  targetBankAccountId: '1030',
  counterAccountId: '1110',
  isTransfer: true,
  requiresReview: false,
  routeLabel: '1110 → 1030'
});

assert.deepEqual(resolveTrRouting({ category: 'DELIVERY', type: 'TRANSFER_OUT', amount: -1000 }), {
  category: 'DELIVERY',
  bookingKind: 'delivery',
  targetBankAccountId: '1110',
  counterAccountId: '1120',
  isTransfer: true,
  requiresReview: true,
  routeLabel: '1110 → 1120'
});

assert.deepEqual(resolveTrRouting({ category: 'DELIVERY', type: 'TRANSFER_IN', amount: 1000 }), {
  category: 'DELIVERY',
  bookingKind: 'delivery',
  targetBankAccountId: '1110',
  counterAccountId: '1120',
  isTransfer: true,
  requiresReview: true,
  routeLabel: '1120 → 1110'
});

assert.equal(formatTrFeeTaxNote(1, 2.5), 'Gebühr 1,00 € · Steuer 2,50 €');
assert.equal(formatTrFeeTaxNote(0, 0), '');

// 16. Trade Republic mapRow: CASH, TRADING (inkl. fee/tax), DELIVERY, transaction_id
{
  const tr = BANK_PROFILES.tr_csv;
  const cashRow = tr.mapRow({
    transaction_id: 'TX-CASH-1',
    date: '2026-12-01',
    category: 'CASH',
    type: 'CUSTOMER_INPAYMENT',
    amount: '500.00',
    name: 'Max Mustermann',
    description: 'Einzahlung'
  });
  assert.equal(cashRow.targetBankAccountId, '1030');
  assert.equal(cashRow.counterAccountId, null);
  assert.equal(cashRow.bookingKind, 'cash');
  assert.equal(cashRow.isTransfer, false);
  assert.equal(cashRow.ref, 'tr:TX-CASH-1');

  const buyRow = tr.mapRow({
    transaction_id: 'TX-BUY-1',
    date: '2026-12-02',
    category: 'TRADING',
    type: 'BUY',
    amount: '-100.00',
    name: 'MSCI World ETF',
    description: 'Sparplan',
    fee: '1.00',
    tax: '0.00'
  });
  assert.equal(buyRow.targetBankAccountId, '1030');
  assert.equal(buyRow.counterAccountId, '1110');
  assert.equal(buyRow.bookingKind, 'trading');
  assert.equal(buyRow.isTransfer, true);
  assert.equal(buyRow.requiresReview, false);
  assert.equal(buyRow.routeLabel, '1030 → 1110');
  assert.equal(buyRow.fee, 1);
  assert.equal(buyRow.tax, undefined);
  assert.match(buyRow.purpose, /Gebühr 1,00 €/);

  const delivRow = tr.mapRow({
    transaction_id: 'TX-DEL-1',
    date: '2026-12-03',
    category: 'DELIVERY',
    type: 'TRANSFER_OUT',
    amount: '-450.00',
    name: 'Depotübertrag',
    description: 'Auslieferung'
  });
  assert.equal(delivRow.targetBankAccountId, '1110');
  assert.equal(delivRow.counterAccountId, '1120');
  assert.equal(delivRow.bookingKind, 'delivery');
  assert.equal(delivRow.isTransfer, true);
  assert.equal(delivRow.requiresReview, true);
  assert.equal(delivRow.routeLabel, '1110 → 1120');
}

// 17. importCsvFile: Multi-Konto-Verbuchung & counterAccountOverrides für DELIVERY
{
  const posted = [];
  const mockSb = {
    from() {
      return {
        select() {
          return {
            async in() { return { data: [], error: null }; },
            eq() { return this; },
            neq() { return this; },
            gte() { return this; },
            lte() { return this; },
            order() { return this; },
            limit() { return Promise.resolve({ data: [], error: null }); },
            range() { return Promise.resolve({ data: [], error: null }); }
          };
        }
      };
    }
  };
  const mockLedger = {
    clearMerchantCache() {},
    async preloadMerchantContext() {},
    async preloadMerchants() {},
    async postBankTransaction(args) {
      posted.push(args);
      return { id: `doc-${posted.length}`, skipped: false, targetAccountId: args.targetAccountId };
    }
  };
  const importer = new BankImporter(mockSb, mockLedger);
  const tr = BANK_PROFILES.tr_csv;
  const rows = [
    tr.mapRow({ transaction_id: 'T1', date: '2026-12-01', category: 'CASH', type: 'CUSTOMER_INBOUND', amount: '200.00', name: 'Einzahlung' }),
    tr.mapRow({ transaction_id: 'T2', date: '2026-12-02', category: 'TRADING', type: 'BUY', amount: '-150.00', name: 'ETF Kauf', fee: '1.00' }),
    tr.mapRow({ transaction_id: 'T3', date: '2026-12-03', category: 'TRADING', type: 'SELL', amount: '180.00', name: 'ETF Verkauf', tax: '4.50' }),
    tr.mapRow({ transaction_id: 'T4', date: '2026-12-04', category: 'DELIVERY', type: 'TRANSFER_OUT', amount: '-500.00', name: 'Depotübertrag' })
  ];
  const stats = await importer.importCsvFile(null, 'tr_csv', {
    bankAccountId: '1030',
    previewData: { profileKey: 'tr_csv', profile: tr, rows, ignoredZero: 0, skippedInvalid: 0 },
    previewDedupeDone: true,
    counterAccountOverrides: new Map([[3, '1125']])
  });
  assert.equal(stats.booked, 4);
  assert.equal(posted.length, 4);

  const byDate = Object.fromEntries(posted.map(p => [p.postingDate, p]));
  assert.equal(byDate['2026-12-01'].bankAccountId, '1030');
  assert.equal(byDate['2026-12-01'].targetAccountId, '4990');
  assert.equal(byDate['2026-12-01'].skipAutoRules, false);

  assert.equal(byDate['2026-12-02'].bankAccountId, '1030');
  assert.equal(byDate['2026-12-02'].targetAccountId, '1110');
  assert.equal(byDate['2026-12-02'].skipAutoRules, true);
  assert.equal(byDate['2026-12-02'].amount, -150);

  assert.equal(byDate['2026-12-03'].bankAccountId, '1030');
  assert.equal(byDate['2026-12-03'].targetAccountId, '1110');
  assert.equal(byDate['2026-12-03'].skipAutoRules, true);
  assert.equal(byDate['2026-12-03'].amount, 180);

  assert.equal(byDate['2026-12-04'].bankAccountId, '1110');
  assert.equal(byDate['2026-12-04'].targetAccountId, '1125');
  assert.equal(byDate['2026-12-04'].skipAutoRules, true);
  assert.equal(byDate['2026-12-04'].amount, -500);
}

// 18. findContentDuplicates: Multi-Konto (1030 / 1110) inkl. Depot-Altbuchung für TRADING
{
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const FinParse = require('../parse.js');
  const prevWindow = globalThis.window;
  globalThis.window = { FinParse };
  try {
    const existing = [
      {
        id: 'existing-cash',
        posting_date: '2026-12-01',
        status: 'cleared',
        fin_merchants: { name: 'Trade Republic' },
        fin_document_items: [
          { account_id: '1030', amount: 200, description: 'Einzahlung' },
          { account_id: '4990', amount: -200, description: 'Einzahlung' }
        ]
      },
      {
        id: 'existing-legacy-depot',
        posting_date: '2026-12-02',
        status: 'cleared',
        fin_merchants: { name: 'Trade Republic' },
        fin_document_items: [
          { account_id: '1110', amount: -150, description: 'MSCI World ETF Kauf' },
          { account_id: '4990', amount: 150, description: 'MSCI World ETF Kauf' }
        ]
      },
      {
        id: 'existing-delivery',
        posting_date: '2026-12-04',
        status: 'cleared',
        fin_merchants: { name: 'Trade Republic' },
        fin_document_items: [
          { account_id: '1110', amount: -500, description: 'Depotübertrag' },
          { account_id: '1120', amount: 500, description: 'Depotübertrag' }
        ]
      }
    ];
    const mockSb = {
      from() {
        return {
          select() {
            return {
              neq() { return this; },
              gte() { return this; },
              lte() { return this; },
              async range() { return { data: existing, error: null }; }
            };
          }
        };
      }
    };
    const importer = new BankImporter(mockSb, {});
    const tr = BANK_PROFILES.tr_csv;
    const remaining = [
      { idx: 0, tx: tr.mapRow({ date: '2026-12-01', category: 'CASH', type: 'CUSTOMER_INBOUND', amount: '200.00', name: 'Einzahlung' }) },
      { idx: 1, tx: tr.mapRow({ date: '2026-12-02', category: 'TRADING', type: 'BUY', amount: '-150.00', name: 'MSCI World ETF', description: 'Kauf' }) },
      { idx: 2, tx: tr.mapRow({ date: '2026-12-04', category: 'DELIVERY', type: 'TRANSFER_OUT', amount: '-500.00', name: 'Depotübertrag' }) },
      { idx: 3, tx: tr.mapRow({ date: '2026-12-05', category: 'TRADING', type: 'BUY', amount: '-75.00', name: 'Neuer ETF', description: 'Sparplan' }) }
    ];
    const dups = await importer.findContentDuplicates(remaining, '1030');
    assert.equal(dups.length, 3);
    assert.deepEqual(dups.map(d => d.idx).sort(), [0, 1, 2]);
    const tradingDup = dups.find(d => d.idx === 1);
    assert.equal(tradingDup.legacyDepotMatch, true);
    assert.equal(tradingDup.matchedAccount, '1110');
  } finally {
    globalThis.window = prevWindow;
  }
}

console.log('importer.test.js OK');
