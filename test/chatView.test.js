import assert from 'node:assert/strict';
import { ChatController } from '../chatView.js';

const accounts = [
  { id: '1010', name: 'DKB Giro', account_class: 'ASSET' },
  { id: '4520', name: 'Reisekosten', account_class: 'EXPENSE' },
  { id: '4530', name: 'Gastronomie', account_class: 'EXPENSE' },
  { id: '3900', name: 'Erstattungen', account_class: 'REVENUE' }
];

const costObjects = [
  { id: 'cc-reisen', code: '5000-REISEN', name: 'Reisen', type: 'COST_CENTER', status: 'ACTIVE' },
  {
    id: 'io-koeln',
    code: '10002',
    name: 'Besuch Köln Nov 2025',
    type: 'INTERNAL_ORDER',
    status: 'CLOSED',
    parent_cost_object_id: 'cc-reisen',
    period_year: 2025,
    period_month: 11,
    total_budget: 400
  },
  {
    id: 'io-berlin',
    code: '10003',
    name: 'Besuch Berlin',
    type: 'INTERNAL_ORDER',
    status: 'ACTIVE',
    parent_cost_object_id: 'cc-reisen',
    period_year: 2026,
    period_month: 2
  }
];

const docItems = [
  {
    id: 'it-1',
    account_id: '4520',
    amount: 89.9,
    description: 'ICE Ticket Köln',
    cost_object_id: 'io-koeln',
    accrual_months: 1,
    fin_documents: { id: 'd-1', posting_date: '2025-10-20', status: 'cleared', total_amount: -89.9, fin_merchants: { name: 'Deutsche Bahn' } }
  },
  {
    id: 'it-2',
    account_id: '4520',
    amount: 140,
    description: 'Hotel 2 Nächte',
    cost_object_id: 'io-koeln',
    accrual_months: 1,
    fin_documents: { id: 'd-2', posting_date: '2025-11-15', status: 'cleared', total_amount: -140, fin_merchants: { name: 'Motel One' } }
  },
  {
    id: 'it-3',
    account_id: '4530',
    amount: 35.5,
    description: 'Brauhaus',
    cost_object_id: 'io-koeln',
    accrual_months: 1,
    fin_documents: { id: 'd-3', posting_date: '2025-11-16', status: 'cleared', total_amount: -35.5, fin_merchants: { name: 'Früh am Dom' } }
  },
  {
    id: 'it-4',
    account_id: '4520',
    amount: 55,
    description: 'Bahn Berlin',
    cost_object_id: 'io-berlin',
    accrual_months: 1,
    fin_documents: { id: 'd-4', posting_date: '2026-02-10', status: 'cleared', total_amount: -55, fin_merchants: { name: 'Deutsche Bahn' } }
  }
];

function createMockSb() {
  return {
    from(table) {
      if (table === 'fin_cost_objects') {
        return {
          select() { return this; },
          order: async () => ({ data: costObjects, error: null })
        };
      }
      if (table === 'fin_document_items') {
        let inIds = null;
        return {
          select() { return this; },
          in(_col, vals) { inIds = vals; return this; },
          neq() { return this; },
          range: async (from, to) => {
            if (from > 0) return { data: [], error: null };
            const rows = docItems.filter(it => !inIds || inIds.includes(it.cost_object_id));
            return { data: rows.slice(from, to + 1), error: null };
          }
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    }
  };
}

const chat = new ChatController(createMockSb(), () => {}, () => accounts);

// 1. ledger_list_cost_objects findet auch abgeschlossene Innenaufträge über Name/Zeitraum
{
  const res = await chat.runTool('ledger_list_cost_objects', { query: 'Köln' });
  assert.equal(res.totalMatched, 1);
  assert.equal(res.cost_objects[0].id, 'io-koeln');
  assert.equal(res.cost_objects[0].status, 'CLOSED');
  assert.equal(res.cost_objects[0].parent_code, '5000-REISEN');
}

// 2. ledger_cost_object_summary summiert alle Buchungen inkl. Vorausbuchung im Oktober
{
  const res = await chat.runTool('ledger_cost_object_summary', { cost_object_id: 'io-koeln' });
  assert.equal(res.found, true);
  assert.equal(res.item_count, 3);
  assert.equal(res.total_expense_eur, 265.4);
  assert.equal(res.by_account[0].account_id, '4520');
  assert.equal(res.by_account[0].amount_eur, 229.9);
  assert.equal(res.items[0].date, '2025-10-20');
}

// 3. Datumsfilter zeigt Zeitraum-Summe UND Gesamtsumme über alle Daten
{
  const res = await chat.runTool('ledger_cost_object_summary', {
    query: 'Köln',
    from_date: '2025-11-01',
    to_date: '2025-11-30'
  });
  assert.equal(res.item_count, 2);
  assert.equal(res.total_expense_eur, 175.5);
  assert.equal(res.all_dates_item_count, 3);
  assert.equal(res.all_dates_expense_eur, 265.4);
}

// 4. Mehrdeutige Suche liefert Auswahlhilfe statt falscher Summe
{
  const res = await chat.runTool('ledger_cost_object_summary', { query: 'Besuch' });
  assert.equal(res.ambiguous, true);
  assert.equal(res.matches.length, 2);
}

// 5. Kostenstelle aggregiert zugehörige Innenaufträge
{
  const res = await chat.runTool('ledger_cost_object_summary', { cost_object_id: 'cc-reisen' });
  assert.equal(res.found, true);
  assert.equal(res.total_expense_eur, 320.4);
  assert.equal(res.by_child_order.length, 2);
}

// 6. set_journal_filter: Sammelkonto-Expansion, Validierung & Reset
{
  const calls = [];
  const filterAccounts = [
    { id: '1010', name: 'DKB Giro', account_class: 'ASSET', parent_id: '1000' },
    { id: '4500', name: 'Freizeit', account_class: 'EXPENSE', parent_id: null },
    { id: '4510', name: 'Urlaub', account_class: 'EXPENSE', parent_id: '4500' },
    { id: '4520', name: 'Reisekosten', account_class: 'EXPENSE', parent_id: '4500' },
    { id: '4530', name: 'Gastronomie', account_class: 'EXPENSE', parent_id: '4500' }
  ];
  const chatFilter = new ChatController(
    createMockSb(),
    () => {},
    () => filterAccounts,
    {
      onApplyJournalFilter: async (patch, source) => {
        calls.push({ patch, source });
        return { matchedCount: patch.reset ? 12 : 4, appliedFilters: patch };
      }
    }
  );

  // 6a. Sammelkonto 4500 mit includeChildren: true
  const r1 = await chatFilter.runTool('set_journal_filter', {
    accounts: ['4500'],
    includeChildren: true
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.source, 'ai');
  assert.equal(r1.matchedCount, 4);
  assert.equal(r1.expandedAccounts.length, 1);
  assert.equal(r1.expandedAccounts[0].root, '4500');
  assert.deepEqual(r1.expandedAccounts[0].children, ['4510', '4520', '4530']);
  assert.equal(calls.length, 1);

  // 6b. Kombination Kostenstelle + Innenauftrag + Zeitraum
  const r2 = await chatFilter.runTool('set_journal_filter', {
    costCenter: '5000-REISEN',
    internalOrder: '10002',
    dateFrom: '2025-11-01',
    dateTo: '2025-11-30'
  });
  assert.equal(r2.ok, true);
  assert.equal(calls[1].patch.costCenter, '5000-REISEN');
  assert.equal(calls[1].patch.internalOrder, '10002');
  assert.equal(calls[1].source, 'ai');

  // 6c. Ungültige Kontonummer wird sauber abgewiesen (kein State-Update!)
  const rBadAcc = await chatFilter.runTool('set_journal_filter', { accounts: ['9999'] });
  assert.ok(rBadAcc.error);
  assert.deepEqual(rBadAcc.invalid_accounts, ['9999']);
  assert.equal(calls.length, 2);

  // 6d. Ungültiges ISO-Datum & umgedrehter Zeitraum werden abgewiesen
  const rBadDate = await chatFilter.runTool('set_journal_filter', { dateFrom: '2025-02-31' });
  assert.ok(rBadDate.error);
  const rBadRange = await chatFilter.runTool('set_journal_filter', { dateFrom: '2025-12-01', dateTo: '2025-11-01' });
  assert.ok(rBadRange.error);
  const rBadAmt = await chatFilter.runTool('set_journal_filter', { minAmount: 100, maxAmount: 20 });
  assert.ok(rBadAmt.error);
  assert.equal(calls.length, 2);

  // 6e. Unbekanntes Tool wird abgewiesen
  const rUnknown = await chatFilter.runTool('delete_all_documents', {});
  assert.ok(rUnknown.error);
  assert.equal(calls.length, 2);

  // 6f. Reset-Tool setzt Filter zurück
  const rReset = await chatFilter.runTool('reset_journal_filters', {});
  assert.equal(rReset.ok, true);
  assert.equal(rReset.reset, true);
  assert.equal(rReset.source, 'manual');
  assert.equal(rReset.matchedCount, 12);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].patch.reset, true);
}

console.log('chatView: alle Tests ok');
