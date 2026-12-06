import assert from 'node:assert/strict';
import { buildAiPrompt, normalizeAiSuggestion } from '../aiSuggest.js';

const accounts = [
  { id: '3000', name: 'Gehalt', account_class: 'REVENUE' },
  { id: '4310', name: 'Miete', account_class: 'EXPENSE' },
  { id: '4520', name: 'Reisekosten', account_class: 'EXPENSE' },
  { id: '4990', name: 'Klärung', account_class: 'EXPENSE' }
];
const validAccountIds = new Set(['3000', '4310', '4520', '4990']);

const costObjects = [
  { id: 'cc-1', code: '1000-WOHNEN', name: 'Wohnen', type: 'COST_CENTER', status: 'ACTIVE' },
  { id: 'io-1', code: '10001', name: 'Sommerurlaub', type: 'INTERNAL_ORDER', status: 'ACTIVE', parent_cost_object_id: 'cc-1', period_year: 2026, period_month: 7 },
  { id: 'pc-1', code: 'PC_BERUF', name: 'Beruf & Gehalt', type: 'PROFIT_CENTER', status: 'ACTIVE' },
  { id: 'pc-closed', code: 'PC_ALT', name: 'Alt', type: 'PROFIT_CENTER', status: 'CLOSED' }
];
const closedCoIds = new Set(['pc-closed']);

// 1. Prompt für Ausgaben kennzeichnet Kostenstelle, Innenauftrag (inkl. Kostenstelle & Periode) und Profit Center korrekt
const outPrompt = buildAiPrompt({
  merchantName: 'Deutsche Bahn',
  purpose: 'ICE Fahrt',
  amount: 89.5,
  postingDate: '2026-07-10',
  accounts,
  costObjects,
  validAccountIds,
  closedCoIds
});
assert.ok(outPrompt.includes('1000-WOHNEN – Wohnen (Kostenstelle)'), 'Kostenstelle im Prompt');
assert.ok(outPrompt.includes('10001 – Sommerurlaub (Innenauftrag, Kostenstelle: 1000-WOHNEN, 07/2026)'), 'Innenauftrag inkl. Eltern-KSt und Periode');
assert.ok(outPrompt.includes('PC_BERUF – Beruf & Gehalt (Profit Center)'), 'Profit Center korrekt als Profit Center markiert');
assert.ok(!outPrompt.includes('PC_ALT'), 'Abgeschlossene Objekte nicht im Prompt');
assert.ok(outPrompt.includes('Für Ausgaben kein Profit Center wählen'), 'Ausgaben-Regel im Prompt');

// 2. Prompt für Einnahmen/Erlöse weist auf Profit Center hin
const inPrompt = buildAiPrompt({
  merchantName: 'Arbeitgeber GmbH',
  purpose: 'Gehalt Juli',
  amount: -3200,
  postingDate: '2026-07-31',
  accounts,
  costObjects,
  validAccountIds,
  closedCoIds
});
assert.ok(inPrompt.includes('passendes Profit Center'), 'Profit-Center-Regel bei Erlösen');

// 3. Normalisierung: Ausgabe mit Kostenstelle / Innenauftrag / Code-Fallback / Profit-Center-Schutz
const sCc = normalizeAiSuggestion(
  { account_id: '4310', cost_object_id: 'cc-1', accrual_months: 1, reason: 'Miete' },
  { amount: 900, costObjects, validAccountIds, closedCoIds }
);
assert.equal(sCc.account_id, '4310');
assert.equal(sCc.cost_object_id, 'cc-1');

const sIoByCode = normalizeAiSuggestion(
  { account_id: '4520', cost_object_id: '10001', accrual_months: 1, reason: 'Urlaub' },
  { amount: 89.5, costObjects, validAccountIds, closedCoIds }
);
assert.equal(sIoByCode.cost_object_id, 'io-1');

const sPcBlockedOnOutflow = normalizeAiSuggestion(
  { account_id: '4310', cost_object_id: 'pc-1', accrual_months: 1, reason: 'Test' },
  { amount: 50, costObjects, validAccountIds, closedCoIds }
);
assert.equal(sPcBlockedOnOutflow.cost_object_id, '', 'Profit Center wird bei Ausgabe verworfen');

// 4. Normalisierung: Erlös mit Profit Center (per UUID oder Code)
const sPcInflow = normalizeAiSuggestion(
  { account_id: '3000', cost_object_id: 'PC_BERUF', accrual_months: 1, reason: 'Gehalt' },
  { amount: -3200, costObjects, validAccountIds, closedCoIds }
);
assert.equal(sPcInflow.account_id, '3000');
assert.equal(sPcInflow.cost_object_id, 'pc-1');

// 5. Abgeschlossenes Objekt und 4990 werden abgelehnt
const sClosed = normalizeAiSuggestion(
  { account_id: '3000', cost_object_id: 'pc-closed', reason: 'Alt' },
  { amount: -100, costObjects, validAccountIds, closedCoIds }
);
assert.equal(sClosed.cost_object_id, '');

const s4990 = normalizeAiSuggestion(
  { account_id: '4990', cost_object_id: 'cc-1', reason: 'Unklar' },
  { amount: 10, costObjects, validAccountIds, closedCoIds }
);
assert.equal(s4990, null);

console.log('aiSuggest: alle Tests ok');
