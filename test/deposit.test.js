import assert from 'node:assert/strict';
import {
  DEPOSIT_DEBIT_ACCOUNT,
  DEPOSIT_CONTRA_ACCOUNT,
  buildDepositPrompt,
  normalizeDepositResult,
  formatDepositDescription,
  buildDepositDocumentPayload,
  parseJsonResponse
} from '../deposit.js';

// 1. Prompt enthält deutsche Pfandsätze und JSON-Struktur
const prompt = buildDepositPrompt();
assert.ok(prompt.includes('0.25 EUR'), 'Prompt enthält 0.25 EUR Einwegpfand');
assert.ok(prompt.includes('0.15 EUR'), 'Prompt enthält 0.15 EUR Mehrwegpfand');
assert.ok(prompt.includes('0.08 EUR'), 'Prompt enthält 0.08 EUR Bierpfand');
assert.ok(prompt.includes('"unit_deposit"'), 'Prompt enthält JSON-Feld unit_deposit');

// 2. JSON-Antwort mit Markdown-Fence wird sauber geparst
const fenced = parseJsonResponse('```json\n{"items":[{"label":"PET-Einweg","count":10,"unit_deposit":0.25}],"notes":"Küche"}\n```');
assert.equal(fenced.items.length, 1);
assert.equal(fenced.notes, 'Küche');

// 3. Normalisierung berechnet Beträge deterministisch und filtert ungültige Zeilen
const normalized = normalizeDepositResult({
  items: [
    { label: 'PET-Einwegflaschen', count: 10, unit_deposit: 0.25 },
    { label: 'Mehrweg-Bierflaschen', count: 10, unit_deposit: 0.08 },
    { label: 'Bügelflaschen', count: 8, unit_deposit: '0,15' },
    { label: 'Weinflasche (pfandfrei)', count: 2, unit_deposit: 0 },
    { label: 'Ungültig', count: -1, unit_deposit: 0.25 }
  ],
  notes: 'Eine Flasche hinten teilweise verdeckt'
});
assert.equal(normalized.items.length, 3);
assert.equal(normalized.totalCount, 28);
assert.equal(normalized.totalAmount, 4.5); // 2.50 + 0.80 + 1.20 = 4.50
assert.equal(normalized.items[0].line_total, 2.5);
assert.equal(normalized.items[1].line_total, 0.8);
assert.equal(normalized.items[2].line_total, 1.2);

// 4. Buchungsbeschreibung und ausgeglichener Beleg (Soll 1320 / Haben 2000)
const desc = formatDepositDescription(normalized.items, 'Küche');
assert.ok(desc.includes('10× PET-Einwegflaschen (0,25 €)'), 'Beschreibung enthält Stückzahl und Pfandsatz');
assert.ok(desc.includes('Küche'), 'Beschreibung enthält Notiz');

const payload = buildDepositDocumentPayload({
  items: normalized.items,
  postingDate: '2026-12-07',
  notes: 'Küche'
});
assert.equal(payload.p_doc_date, '2026-12-07');
assert.equal(payload.p_posting_date, '2026-12-07');
assert.equal(payload.p_total_amount, 4.5);
assert.equal(payload.p_status, 'cleared');
assert.equal(payload.p_source, 'manual');
assert.equal(payload.p_items.length, 2);
assert.equal(payload.p_items[0].account_id, DEPOSIT_DEBIT_ACCOUNT);
assert.equal(payload.p_items[0].amount, 4.5);
assert.equal(payload.p_items[1].account_id, DEPOSIT_CONTRA_ACCOUNT);
assert.equal(payload.p_items[1].amount, -4.5);
const sum = Math.round((payload.p_items[0].amount + payload.p_items[1].amount) * 100) / 100;
assert.equal(sum, 0, 'Beleg muss ausgeglichen sein (Soll + Haben = 0)');

const payloadWithHash = buildDepositDocumentPayload({
  items: normalized.items,
  postingDate: '2026-12-07',
  notes: 'Küche',
  rawHash: 'deposit:test-key-1'
});
assert.equal(payloadWithHash.p_raw_hash, 'deposit:test-key-1');

// 5. Betrag <= 0 wird abgelehnt
assert.throws(
  () => buildDepositDocumentPayload({ items: [], totalAmount: 0, postingDate: '2026-12-07' }),
  /größer als 0,00 €/
);

console.log('deposit: alle Tests ok');
