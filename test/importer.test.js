import assert from 'node:assert/strict';
import { BankImporter, HASH_CHUNK_SIZE, BANK_PROFILES, detectBankProfileFromText, normalizeHashText, buildImportBaseKey, computeImportHashes } from '../importer.js';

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

console.log('importer.test.js OK');
