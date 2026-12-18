import assert from 'node:assert/strict';
import { buildAiPrompt, normalizeAiSuggestion } from '../aiSuggest.js';

const accounts = [
  { id: '3000', name: 'Gehalt', account_class: 'REVENUE' },
  { id: '4300', name: 'Wohnen (Sammelkonto)', account_class: 'EXPENSE' },
  { id: '4310', name: 'Miete', account_class: 'EXPENSE' },
  { id: '4500', name: 'Freizeit (Sammelkonto)', account_class: 'EXPENSE' },
  { id: '4520', name: 'Reisekosten', account_class: 'EXPENSE' },
  { id: '4990', name: 'Klärung', account_class: 'EXPENSE' }
];
const validAccountIds = new Set(['3000', '4310', '4520', '4990']);

// 1. Prompt enthält ausschließlich bebuchbare Sachkonten (ohne Sammelkonten/4990) und fragt keine Kontierungsobjekte ab
const outPrompt = buildAiPrompt({
  merchantName: 'Deutsche Bahn',
  purpose: 'ICE Fahrt',
  amount: 89.5,
  postingDate: '2026-07-10',
  accounts,
  validAccountIds
});
assert.ok(outPrompt.includes('4520: Reisekosten'), 'Bebuchbares Sachkonto im Prompt');
assert.ok(!outPrompt.includes('4300:'), 'Sammelkonto 4300 nicht im Prompt');
assert.ok(!outPrompt.includes('4500:'), 'Sammelkonto 4500 nicht im Prompt');
assert.ok(!outPrompt.includes('4990:'), 'Klärkonto 4990 nicht im Prompt');
assert.ok(!outPrompt.includes('"cost_object_id"'), 'Keine Kontierungsobjekt-Abfrage im Prompt');

// 2. Normalisierung: übernimmt gültiges Sachkonto, lässt cost_object_id immer leer
const sAccOnly = normalizeAiSuggestion(
  { account_id: '4310', cost_object_id: 'cc-1', accrual_months: 1, reason: 'Miete' },
  { validAccountIds }
);
assert.equal(sAccOnly.account_id, '4310');
assert.equal(sAccOnly.cost_object_id, '', 'Kostenstelle/Innenauftrag wird nie per KI vorausgefüllt');

// 3. Sammelkonten und 4990 werden strikt abgelehnt
const sSummary = normalizeAiSuggestion(
  { account_id: '4500', reason: 'Sammelkonto' },
  { validAccountIds: new Set(['3000', '4310', '4500', '4520']) }
);
assert.equal(sSummary, null, 'Sammelkonto 4500 wird verworfen');

const s4990 = normalizeAiSuggestion(
  { account_id: '4990', cost_object_id: 'cc-1', reason: 'Unklar' },
  { validAccountIds }
);
assert.equal(s4990, null, 'Klärkonto 4990 wird verworfen');

console.log('aiSuggest: alle Tests ok');
