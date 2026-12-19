import assert from 'node:assert/strict';
import { LedgerService } from '../ledger.js';

// 1. Atomare Reklassifizierung über fin_reclassify_document
{
  const rpcCalls = [];
  const sb = {
    rpc: async (name, params) => {
      rpcCalls.push({ name, params });
      return { data: 'new-doc-uuid', error: null };
    }
  };
  const ledger = new LedgerService(sb);
  const newId = await ledger.reclassifyOrSplitDocument(
    'orig-1',
    '1010',
    -42.5,
    [
      { account_id: '4310', amount: 30.0, description: 'Miete', cost_object_id: 'co-1', accrual_months: 3 },
      { account_id: '4510', amount: 12.5, description: 'Freizeit' }
    ],
    { notes: '  Notiz mit Leerzeichen  ' }
  );

  assert.equal(newId, 'new-doc-uuid');
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].name, 'fin_reclassify_document');
  assert.deepEqual(rpcCalls[0].params, {
    p_orig_doc_id: 'orig-1',
    p_bank_amount: 42.5,
    p_notes: 'Notiz mit Leerzeichen',
    p_items: [
      { account_id: '1010', amount: -42.5, description: 'Split-Buchung Bankseite' },
      { account_id: '4310', amount: 30, description: 'Miete', cost_object_id: 'co-1', accrual_months: 3 },
      { account_id: '4510', amount: 12.5, description: 'Freizeit' }
    ]
  });
}

// 2. Bereits storniert -> verständlicher Fehler, kein Legacy-Fallback
{
  const rpcCalls = [];
  const sb = {
    rpc: async (name) => {
      rpcCalls.push(name);
      return { data: null, error: { message: 'Beleg orig-2 wurde bereits storniert.' } };
    }
  };
  const ledger = new LedgerService(sb);
  await assert.rejects(
    () => ledger.reclassifyOrSplitDocument('orig-2', '1010', -10, [{ account_id: '4510', amount: 10 }]),
    /bereits storniert/i
  );
  assert.deepEqual(rpcCalls, ['fin_reclassify_document']);
}

// 3. Fehlende RPC (PGRST202) -> automatischer Fallback auf Legacy-Flow
{
  const rpcCalls = [];
  const sb = {
    rpc: async (name) => {
      rpcCalls.push(name);
      if (name === 'fin_reclassify_document') {
        return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.fin_reclassify_document' } };
      }
      if (name === 'fin_reverse_document') return { data: 'rev-1', error: null };
      if (name === 'fin_post_document') return { data: 'legacy-new-1', error: null };
      return { data: null, error: null };
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => ({
            data: {
              status: 'open',
              doc_date: '2026-12-01',
              posting_date: '2026-12-01',
              merchant_id: 'm-1',
              source: 'bank_import',
              ember_receipt_id: null
            },
            error: null
          })
        })
      }),
      update: () => ({
        eq: async () => ({ error: null })
      })
    })
  };
  const ledger = new LedgerService(sb);
  const id = await ledger.reclassifyOrSplitDocument('orig-3', '1010', -15, [{ account_id: '4510', amount: 15, description: 'Test' }]);
  assert.equal(id, 'legacy-new-1');
  assert.deepEqual(rpcCalls, ['fin_reclassify_document', 'fin_reverse_document', 'fin_post_document']);
}

// 4. Doppel-Aufruf nach erfolgreicher Umbuchung -> idempotent, kein False-Positive-Konflikt
{
  let calls = 0;
  const sb = {
    rpc: async () => {
      calls++;
      if (calls === 1) return { data: 'new-doc-4', error: null };
      return { data: null, error: { message: 'Beleg orig-4 wurde bereits storniert.' } };
    }
  };
  const ledger = new LedgerService(sb);
  const firstId = await ledger.reclassifyOrSplitDocument('orig-4', '1010', -20, [{ account_id: '4510', amount: 20 }]);
  const secondId = await ledger.reclassifyOrSplitDocument('orig-4', '1010', -20, [{ account_id: '4510', amount: 20 }]);
  assert.equal(firstId, 'new-doc-4');
  assert.equal(secondId, 'new-doc-4');
  assert.equal(calls, 1);
}

// 5. reverseDocument meldet Konflikt bei bereits storniertem Beleg und sperrt parallele Aktionen
{
  const sb = {
    rpc: async () => ({ data: null, error: { code: 'P0001', message: 'Beleg orig-5 wurde bereits storniert.' } })
  };
  const ledger = new LedgerService(sb);
  await assert.rejects(
    () => ledger.reverseDocument('orig-5', { localStatus: 'open' }),
    /Beleg wurde bereits storniert oder umgebucht/i
  );

  let release;
  const pending = new Promise(r => { release = r; });
  const slowSb = {
    rpc: async () => { await pending; return { data: 'rev-6', error: null }; }
  };
  const slowLedger = new LedgerService(slowSb);
  const first = slowLedger.reverseDocument('orig-6');
  await assert.rejects(
    () => slowLedger.reverseDocument('orig-6'),
    /Beleg wird bereits umgebucht/i
  );
  await assert.rejects(
    () => slowLedger.reclassifyOrSplitDocument('orig-6', '1010', -10, [{ account_id: '4510', amount: 10 }]),
    /Beleg wird bereits umgebucht/i
  );
  release();
  await first;
}

// 6. Bereits umgebuchter Beleg mit DB-Folgebeleg (raw_hash = reclass:<id>) wird idempotent abgefangen
{
  const sb = {
    rpc: async () => ({ data: null, error: { code: 'P0001', message: 'Beleg orig-7 wurde bereits storniert.' } }),
    from: () => ({
      select: () => ({
        eq: (col, val) => ({
          maybeSingle: async () => {
            if (col === 'raw_hash' && val === 'reclass:orig-7') {
              return { data: { id: 'reclass-doc-7' }, error: null };
            }
            return { data: null, error: null };
          }
        })
      })
    })
  };
  const ledger = new LedgerService(sb);
  const newId = await ledger.reclassifyOrSplitDocument('orig-7', '1010', -27.26, [{ account_id: '4510', amount: 27.26 }]);
  assert.equal(newId, 'reclass-doc-7');
}

console.log('ledger: alle Tests ok');
