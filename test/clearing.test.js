import assert from 'node:assert/strict';
import FinClearing from '../clearing.js';
import FinReport from '../report.js';
import { LedgerService } from '../ledger.js';

// 1. computeOpenAmounts & partial clearing status
{
  const openDocs = [
    { id: 'doc-1', doc_date: '2026-12-01', total_amount: 50, status: 'open', fin_merchants: { name: 'Rewe' }, fin_document_items: [{ account_id: '1900', amount: -50 }] },
    { id: 'doc-2', doc_date: '2026-12-02', total_amount: 30, status: 'open', fin_merchants: { name: 'Edeka' }, fin_document_items: [{ account_id: '1900', amount: -30 }] }
  ];
  const links = [
    { id: 'l-1', open_document_id: 'doc-1', clearing_document_id: 'clr-1', cleared_amount: 20, is_reversed: false },
    { id: 'l-2', open_document_id: 'doc-2', clearing_document_id: 'clr-2', cleared_amount: 30, is_reversed: true }
  ];
  const map = FinClearing.computeOpenAmounts(openDocs, links);
  assert.equal(map.get('doc-1').openAmount, 30);
  assert.equal(map.get('doc-1').clearingStatus, 'partially_cleared');
  assert.equal(map.get('doc-2').openAmount, 30);
  assert.equal(map.get('doc-2').clearingStatus, 'open');
}

// 2. Auto-Matching: 1:1 and n:1 batch match
{
  const openDocs = [
    { id: 'b1', doc_date: '2026-12-10', total_amount: 12.40, status: 'open', fin_merchants: { name: 'DM Drogerie' }, fin_document_items: [{ account_id: '1900', amount: -12.40 }] },
    { id: 'b2', doc_date: '2026-12-11', total_amount: 7.60, status: 'open', fin_merchants: { name: 'DM Drogerie' }, fin_document_items: [{ account_id: '1900', amount: -7.60 }] },
    { id: 'b3', doc_date: '2026-12-12', total_amount: 45.00, status: 'open', fin_merchants: { name: 'Rewe Markt' }, fin_document_items: [{ account_id: '1900', amount: -45.00 }] }
  ];
  const csvRows = [
    { postingDate: '2026-12-12', amount: -20.00, counterparty: 'DM Drogerie Markt', purpose: 'Kartenzahlung' },
    { postingDate: '2026-12-13', amount: -45.00, counterparty: 'REWE SAGT DANKE', purpose: 'EC-Lastschrift' }
  ];
  const matches = FinClearing.matchCsvRowsToEmber1900(csvRows, openDocs, []);
  assert.equal(matches[0].tier, 'strong');
  assert.equal(matches[0].best.matchType, 'n:1');
  assert.deepEqual(matches[0].best.docIds.sort(), ['b1', 'b2']);
  assert.equal(matches[0].best.diff, 0);

  assert.equal(matches[1].tier, 'strong');
  assert.equal(matches[1].best.matchType, '1:1');
  assert.deepEqual(matches[1].best.docIds, ['b3']);
}

// 3. LedgerService: n:1 clearing + difference account + Unmatch flow
{
  const state = {
    docs: [
      { id: 'r1', doc_date: '2026-12-10', posting_date: '2026-12-10', total_amount: 12.40, status: 'open', source: 'ember_receipt', fin_document_items: [{ account_id: '4610', amount: 12.40 }, { account_id: '1900', amount: -12.40 }] },
      { id: 'r2', doc_date: '2026-12-11', posting_date: '2026-12-11', total_amount: 7.60, status: 'open', source: 'ember_receipt', fin_document_items: [{ account_id: '4610', amount: 7.60 }, { account_id: '1900', amount: -7.60 }] }
    ],
    links: [],
    rpcs: []
  };

  let seq = 1;
  const sb = {
    rpc: async (name, params) => {
      state.rpcs.push({ name, params });
      if (name === 'fin_post_document') {
        const id = `doc-gen-${seq++}`;
        const sum = params.p_items.reduce((s, i) => s + Number(i.amount), 0);
        assert.ok(Math.abs(sum) < 0.001, `Beleg nicht ausgeglichen: Summe=${sum}`);
        state.docs.push({
          id,
          doc_date: params.p_doc_date,
          posting_date: params.p_posting_date,
          total_amount: params.p_total_amount,
          status: params.p_status,
          source: params.p_source,
          fin_document_items: params.p_items
        });
        return { data: id, error: null };
      }
      if (name === 'fin_reverse_document') {
        const d = state.docs.find(x => x.id === params.p_doc_id);
        if (d) d.status = 'reversed';
        return { data: `rev-${params.p_doc_id}`, error: null };
      }
      return { data: null, error: null };
    },
    from: (table) => {
      const chain = {
        _filters: [],
        select: () => chain,
        eq: (col, val) => { chain._filters.push([col, val]); return chain; },
        order: () => chain,
        single: async () => {
          let rows = table === 'fin_documents' ? state.docs : state.links;
          for (const [c, v] of chain._filters) rows = rows.filter(r => r[c] === v);
          return { data: rows[0] || null, error: null };
        },
        then: (resolve) => {
          let rows = table === 'fin_documents' ? state.docs : state.links;
          for (const [c, v] of chain._filters) rows = rows.filter(r => r[c] === v);
          resolve({ data: rows, error: null });
        },
        insert: async (rows) => {
          for (const r of rows) state.links.push({ id: `lnk-${seq++}`, ...r });
          return { error: null };
        },
        update: (patch) => ({
          eq: (col, val) => {
            const apply = () => {
              const rows = table === 'fin_documents' ? state.docs : state.links;
              for (const r of rows) if (r[col] === val) Object.assign(r, patch);
            };
            return {
              eq: async (c2, v2) => {
                const rows = table === 'fin_documents' ? state.docs : state.links;
                for (const r of rows) if (r[col] === val && r[c2] === v2) Object.assign(r, patch);
                return { error: null };
              },
              then: (resolve) => { apply(); resolve({ error: null }); }
            };
          }
        })
      };
      return chain;
    }
  };

  const ledger = new LedgerService(sb);

  // n:1 Ausgleich mit 0,50 € Differenz auf Konto 4890
  const res = await ledger.clearEmberReceiptsWithBank({
    emberDocs: [
      { id: 'r1', openAmount: 12.40, originalAmount: 12.40 },
      { id: 'r2', openAmount: 7.60, originalAmount: 7.60 }
    ],
    bankAccountId: '1010',
    bankAmount: -20.50,
    postingDate: '2026-12-12',
    rawHash: 'hash-batch-1',
    differenceAccountId: '4890',
    matchSource: 'manual_import'
  });

  assert.equal(res.differenceAmount, 0.5);
  assert.equal(state.links.length, 2);
  assert.equal(state.docs.find(d => d.id === 'r1').status, 'cleared');
  assert.equal(state.docs.find(d => d.id === 'r2').status, 'cleared');

  // Keine Doppelzählung in GuV / Bilanz (1900 saldiert auf 0,00 €)
  const accounts = [
    { id: '1010', name: 'DKB Giro', account_class: 'asset' },
    { id: '1900', name: 'Verrechnung Ember', account_class: 'asset' },
    { id: '4610', name: 'Lebensmittel', account_class: 'expense' },
    { id: '4890', name: 'Differenzen', account_class: 'expense' }
  ];
  const bals = FinReport.balances(state.docs);
  assert.equal(bals.get('1900') || 0, 0);
  const sum = FinReport.summarize(state.docs, accounts, { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(sum.expense, 20.5);

  // Unmatch-Flow: Verknüpfung lösen -> Clearing-Beleg storniert, 4990-Bankbeleg erzeugt, r1/r2 wieder open
  await ledger.unmatchClearingGroup(res.clearingGroupId);
  assert.equal(state.links.every(l => l.is_reversed === true), true);
  assert.equal(state.docs.find(d => d.id === res.clearingDocId).status, 'reversed');
  assert.equal(state.docs.find(d => d.id === 'r1').status, 'open');
  assert.equal(state.docs.find(d => d.id === 'r2').status, 'open');
  const restored4990 = state.docs.find(d => d.status === 'open' && d.fin_document_items.some(i => i.account_id === '4990'));
  assert.ok(restored4990, 'Bankumsatz wurde auf 4990 wiederhergestellt');
}

// 4. Teilzahlung (absBank < openAmount) -> partially_cleared
{
  const state = {
    docs: [{ id: 'p1', total_amount: 50, status: 'open' }],
    links: []
  };
  const sb = {
    rpc: async () => ({ data: 'clr-part-1', error: null }),
    from: (table) => ({
      insert: async (rows) => { state.links.push(...rows); return { error: null }; },
      update: (patch) => ({
        eq: async (_c, id) => {
          const d = state.docs.find(x => x.id === id);
          if (d) Object.assign(d, patch);
          return { error: null };
        }
      })
    })
  };
  const ledger = new LedgerService(sb);
  await ledger.clearEmberReceiptsWithBank({
    emberDocs: [{ id: 'p1', openAmount: 50, originalAmount: 50 }],
    bankAccountId: '1010',
    bankAmount: -30,
    postingDate: '2026-12-15'
  });
  assert.equal(state.docs[0].status, 'partially_cleared');
  assert.equal(state.links[0].cleared_amount, 30);
}

console.log('clearing.test.js (part 1) OK');

// 5. Line-item clearing (clearing_id / cleared_at, AUGBL/AUGDT):
//    ember-Bon (-93,90 € auf 1900) + ungesplittete Bankbuchung (+100,00 € auf 1900)
//    -> Live-Saldo +6,10 € -> Differenzbuchung +6,10 € auf 4510 / -6,10 € auf 1900
//    -> gemeinsame clearing_id -> Saldo 0,00 € -> FBRA Ausgleich aufheben
{
  // Rundungssicherheit
  const fpBal = FinClearing.calcClearingBalance([{ amount: 0.1 }, { amount: 0.2 }, { amount: -0.3 }]);
  assert.equal(fpBal.sumCents, 0);
  assert.equal(fpBal.isBalanced, true);

  const emberBal = FinClearing.calcClearingBalance([
    { amount: -93.90 },
    { amount: 100.00 }
  ]);
  assert.equal(emberBal.sumCents, 610);
  assert.equal(emberBal.sum, 6.1);
  assert.equal(emberBal.isBalanced, false);
  assert.equal(emberBal.diffItemAmount, -6.1);
  assert.equal(emberBal.diffOffsetAmount, 6.1);
  assert.equal(emberBal.isLargeDiff, false);

  const bigDiffBal = FinClearing.calcClearingBalance([{ amount: -93.90 }, { amount: 130.00 }]);
  assert.equal(bigDiffBal.isLargeDiff, true);

  const state = {
    docs: [
      { id: 'ember-1', status: 'open', source: 'ember_receipt', total_amount: 93.90 },
      { id: 'bank-1', status: 'open', source: 'bank_import', total_amount: 100.00 }
    ],
    items: [
      { id: 'it-e-exp', document_id: 'ember-1', line_no: 1, account_id: '4510', amount: 93.90, clearing_id: null, cleared_at: null },
      { id: 'it-e-1900', document_id: 'ember-1', line_no: 2, account_id: '1900', amount: -93.90, clearing_id: null, cleared_at: null },
      { id: 'it-b-bank', document_id: 'bank-1', line_no: 1, account_id: '1010', amount: -100.00, clearing_id: null, cleared_at: null },
      { id: 'it-b-1900', document_id: 'bank-1', line_no: 2, account_id: '1900', amount: 100.00, clearing_id: null, cleared_at: null }
    ]
  };
  let seq = 1;
  const applyFilters = (rows, filters) => rows.filter(r => filters.every(([op, col, val]) => {
    if (op === 'eq') return r[col] === val;
    if (op === 'in') return val.includes(r[col]);
    return true;
  }));
  const sb = {
    rpc: async (name, params) => {
      if (name === 'fin_post_document') {
        const docId = `diff-${seq++}`;
        const sumCents = params.p_items.reduce((s, i) => s + Math.round(Number(i.amount) * 100), 0);
        assert.equal(sumCents, 0, 'Differenzbeleg muss exakt ausgeglichen sein');
        state.docs.push({
          id: docId,
          status: params.p_status,
          source: params.p_source,
          total_amount: params.p_total_amount
        });
        params.p_items.forEach((it, idx) => {
          state.items.push({
            id: `it-diff-${seq++}`,
            document_id: docId,
            line_no: idx + 1,
            account_id: it.account_id,
            amount: it.amount,
            description: it.description,
            clearing_id: null,
            cleared_at: null,
            cost_object_id: null
          });
        });
        return { data: docId, error: null };
      }
      return { data: null, error: null };
    },
    from: (table) => {
      const rowsRef = () => table === 'fin_documents' ? state.docs : state.items;
      const makeChain = (filters = [], patch = null) => {
        const execute = () => {
          const matched = applyFilters(rowsRef(), filters);
          if (patch) {
            for (const r of matched) Object.assign(r, patch);
          }
          if (table === 'fin_documents') {
            return matched.map(d => ({ ...d, fin_document_items: state.items.filter(i => i.document_id === d.id) }));
          }
          return matched;
        };
        const chain = {
          select: () => chain,
          eq: (col, val) => makeChain([...filters, ['eq', col, val]], patch),
          in: (col, vals) => makeChain([...filters, ['in', col, vals]], patch),
          single: async () => ({ data: execute()[0] || null, error: null }),
          then: (resolve) => resolve({ data: execute(), error: null })
        };
        return chain;
      };
      return {
        select: () => makeChain([]),
        update: (patch) => makeChain([], patch)
      };
    }
  };

  const ledger = new LedgerService(sb);
  const res = await ledger.postClearingDifferenceAndClear({
    items: [
      { id: 'ember-1:1900', docId: 'ember-1', itemIds: ['it-e-1900'], amount: -93.90 },
      { id: 'bank-1:1900', docId: 'bank-1', itemIds: ['it-b-1900'], amount: 100.00 }
    ],
    clearingAccountId: '1900',
    offsetAccountId: '4510',
    costObjectId: 'co-alltag',
    description: 'Trinkgeld / Differenz',
    postingDate: '2026-12-26'
  });

  assert.ok(res.clearingId);
  assert.ok(res.diffDocId);
  assert.equal(res.differenceAmount, 6.1);

  const cleared1900 = state.items.filter(i => i.clearing_id === res.clearingId);
  assert.equal(cleared1900.length, 3);
  assert.equal(FinClearing.calcClearingBalance(cleared1900).isBalanced, true);

  // Prüfe 4510-Aufwand gesamt = 93,90 + 6,10 = 100,00 €
  const exp4510Cents = state.items
    .filter(i => String(i.account_id) === '4510')
    .reduce((s, i) => s + Math.round(Number(i.amount) * 100), 0);
  assert.equal(exp4510Cents, 10000);
  const diffExpItem = state.items.find(i => i.document_id === res.diffDocId && i.account_id === '4510');
  assert.equal(diffExpItem.cost_object_id, 'co-alltag');

  // Original-Belege wurden als cleared markiert
  assert.equal(state.docs.find(d => d.id === 'ember-1').status, 'cleared');
  assert.equal(state.docs.find(d => d.id === 'bank-1').status, 'cleared');

  // Ausgleich aufheben (FBRA)
  const resetRes = await ledger.resetLineItemClearing({ clearingId: res.clearingId });
  assert.equal(resetRes.itemIds.length, 3);
  assert.deepEqual(resetRes.diffDocIds, [res.diffDocId]);
  assert.equal(state.items.every(i => i.clearing_id === null && i.cleared_at === null), true);
  assert.equal(state.docs.find(d => d.id === 'ember-1').status, 'open');
  assert.equal(state.docs.find(d => d.id === 'bank-1').status, 'open');
  // Differenzbeleg bleibt unangetastet (nicht automatisch gelöscht/storniert)
  assert.equal(state.docs.find(d => d.id === res.diffDocId).status, 'cleared');
}

// 6. Gegenbeleg-Formatierung & Zusammenfassung (1:1, Gruppen > 2, Einzelposten)
{
  const ref = FinClearing.formatCounterpartRef({
    merchant: 'EDEKA',
    description: 'Ember-Bon',
    date: '2026-11-30',
    amount: -20.12
  });
  assert.equal(ref, 'EDEKA – Ember-Bon (30.11.2026, -20,12 €)');

  // Keine null/undefined-Strings bei fehlenden Feldern
  const sparseRef = FinClearing.formatCounterpartRef({ merchant: '', description: null, date: '', amount: null });
  assert.equal(sparseRef, 'Beleg');
  assert.ok(!/null|undefined|NaN/i.test(sparseRef));

  // 1:1-Paar
  const members1to1 = [
    { docId: 'd1', merchant: 'Clearing Kassenbon ember', description: 'Bank', date: '2026-12-08', amount: 32.75 },
    { docId: 'd2', merchant: 'EDEKA', description: 'Kassenbon EDEKA (Ember)', date: '2026-12-07', amount: -32.75 }
  ];
  const cp1 = FinClearing.buildCounterpartSummary(members1to1[0], members1to1);
  assert.equal(cp1.isMulti, false);
  assert.equal(cp1.label, 'Gegenbeleg');
  assert.equal(cp1.peers.length, 1);
  assert.equal(cp1.primaryPeer.docId, 'd2');
  assert.equal(cp1.text, 'EDEKA – Kassenbon EDEKA (Ember) (07.12.2026, -32,75 €)');

  // Gruppe mit > 2 Posten (inkl. Differenzbuchung)
  const membersMulti = [
    { docId: 'e1', merchant: 'Alioli.Tapasbar', description: 'Ember-Bon', date: '2026-12-03', amount: -93.90 },
    { docId: 'b1', merchant: 'Alioli.Tapasbar', description: 'Kartenzahlung', date: '2026-12-04', amount: 100.00 },
    { docId: 'x1', merchant: 'Differenzbuchung', description: 'Trinkgeld', date: '2026-12-04', amount: -6.10 }
  ];
  const cpMulti = FinClearing.buildCounterpartSummary(membersMulti[0], membersMulti);
  assert.equal(cpMulti.isMulti, true);
  assert.equal(cpMulti.label, 'Gegenbelege (2)');
  assert.equal(cpMulti.peers.length, 2);
  assert.ok(cpMulti.text.includes('+ 1 weitere'));

  // Einzelposten ohne Gruppe -> null
  assert.equal(FinClearing.buildCounterpartSummary({ docId: 'solo' }, [{ docId: 'solo', amount: 0.24 }]), null);
}

console.log('clearing.test.js OK');
