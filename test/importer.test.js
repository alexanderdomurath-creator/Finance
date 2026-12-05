import assert from 'node:assert/strict';
import { BANK_PROFILES, detectBankProfileFromText } from '../importer.js';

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

console.log('importer.test.js OK');
