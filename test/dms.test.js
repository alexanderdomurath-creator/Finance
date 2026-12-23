// Node-Test für BL-07 in Stash: DMS-Referenz, Ledger-Weitergabe & Offline-Fallback
import assert from 'node:assert/strict';
import {
  normalizeDmsRef,
  isValidDmsRef,
  buildStoragePath,
  formatStorageError,
  fetchDmsBlobUrl,
  lookupDmsRefInStorage,
  enqueueOfflineDms,
  getPendingDmsQueue,
  hasPendingDmsForDoc,
  flushDmsQueue
} from '../dms.js';
import { LedgerService } from '../ledger.js';

// 1. Referenz-Serialisierung & Storage-Pfad
{
  const ref = normalizeDmsRef({
    docId: 'pur_77',
    provider: 'supabase',
    bucket: 'dms-receipts',
    path: 'uid-99/2026/12/pur_77.pdf',
    fileName: 'edeka.pdf',
    mimeType: 'application/pdf',
    size: 55000,
    base64: 'SHOULD_NOT_PERSIST'
  });
  assert.equal(ref.docId, 'pur_77');
  assert.equal(ref.path, 'uid-99/2026/12/pur_77.pdf');
  assert.equal('base64' in ref, false);
  assert.equal(isValidDmsRef(ref), true);
  assert.equal(normalizeDmsRef({ docId: 'only-id' }), null);

  const p = buildStoragePath({ uid: 'uid-99', docKey: 'stash_1', dateStr: '2026-12-13', mimeType: 'image/png' });
  assert.equal(p, 'uid-99/2026/12/stash_1.png');
}

// 2. LedgerService.updateDocumentDmsRef (inkl. Graceful-Fallback bei fehlender Spalte)
{
  const updates = [];
  const sbOk = {
    from: (table) => ({
      update: (vals) => ({
        eq: async (col, id) => {
          updates.push({ table, vals, col, id });
          return { error: null };
        }
      })
    })
  };
  const ledgerOk = new LedgerService(sbOk);
  const res1 = await ledgerOk.updateDocumentDmsRef('doc-1', { docId: 'd1', path: 'u/2026/12/d1.pdf' });
  assert.equal(res1, true);
  assert.equal(updates[0].table, 'fin_documents');
  assert.equal(updates[0].vals.dms_ref.path, 'u/2026/12/d1.pdf');

  const sbMissingCol = {
    from: () => ({
      update: () => ({
        eq: async () => ({ error: { message: 'column "dms_ref" of relation "fin_documents" does not exist' } })
      })
    })
  };
  const ledgerMissing = new LedgerService(sbMissingCol);
  const res2 = await ledgerMissing.updateDocumentDmsRef('doc-1', { docId: 'd1', path: 'u/2026/12/d1.pdf' });
  assert.equal(res2, false);
}

// 3. Transfer-Weitergabe beim Umbuchen (reclassifyOrSplitDocument -> Legacy-Fallback trägt dms_ref weiter)
{
  const dmsUpdates = [];
  const sampleDmsRef = {
    docId: 'pur_88',
    provider: 'supabase',
    bucket: 'dms-receipts',
    path: 'uid-1/2026/12/pur_88.jpg',
    fileName: 'bon.jpg',
    mimeType: 'image/jpeg',
    size: 20480
  };
  const sb = {
    rpc: async (fn) => {
      if (fn === 'fin_reclassify_document') return { data: null, error: { code: 'PGRST202', message: 'Could not find the function fin_reclassify_document' } };
      if (fn === 'fin_reverse_document') return { data: 'rev-1', error: null };
      if (fn === 'fin_post_document') return { data: 'doc-new', error: null };
      return { data: null, error: null };
    },
    from: (table) => ({
      select: () => ({
        eq: () => ({
          single: async () => ({
            data: {
              id: 'doc-orig',
              doc_date: '2026-12-13',
              posting_date: '2026-12-13',
              merchant_id: null,
              status: 'open',
              source: 'ember_receipt',
              ember_receipt_id: null,
              dms_ref: sampleDmsRef,
              fin_document_items: [{ id: 'it-1', account_id: '1900', amount: -25.00 }]
            },
            error: null
          })
        })
      }),
      update: (vals) => ({
        eq: async (col, id) => {
          if (table === 'fin_documents' && vals && 'dms_ref' in vals) {
            dmsUpdates.push({ id, dms_ref: vals.dms_ref });
          }
          return { error: null };
        }
      })
    })
  };
  const ledger = new LedgerService(sb);
  const newId = await ledger.reclassifyOrSplitDocument(
    'doc-orig',
    '1010',
    -25.00,
    [{ account_id: '4510', amount: 25.00, description: 'Essen' }],
    { dmsRef: sampleDmsRef }
  );
  assert.equal(newId, 'doc-new');
  assert.equal(dmsUpdates.length, 1);
  assert.equal(dmsUpdates[0].id, 'doc-new');
  assert.equal(dmsUpdates[0].dms_ref.path, 'uid-1/2026/12/pur_88.jpg');
}

// 4. Offline-Queue & späteres Nachholen (flushDmsQueue)
{
  const lsStore = new Map();
  const idbStore = new Map();
  globalThis.localStorage = {
    getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
    setItem: (k, v) => lsStore.set(k, String(v)),
    removeItem: (k) => lsStore.delete(k)
  };
  const fakeReq = (exec) => {
    const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
    setImmediate(() => exec(req));
    return req;
  };
  const fakeDb = {
    objectStoreNames: { contains: () => true },
    close: () => {},
    transaction: () => {
      const tx = {
        oncomplete: null,
        onerror: null,
        objectStore: () => ({
          put: (rec) => { idbStore.set(rec.id, rec); setImmediate(() => tx.oncomplete && tx.oncomplete()); },
          get: (id) => fakeReq(r => { r.result = idbStore.get(id) || null; r.onsuccess && r.onsuccess(); }),
          delete: (id) => { idbStore.delete(id); setImmediate(() => tx.oncomplete && tx.oncomplete()); }
        })
      };
      return tx;
    }
  };
  globalThis.indexedDB = {
    open: () => fakeReq(r => { r.result = fakeDb; r.onsuccess && r.onsuccess(); })
  };

  const fakeFile = {
    name: 'beleg.pdf',
    type: 'application/pdf',
    size: 4,
    arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer
  };
  await enqueueOfflineDms('doc-off-1', fakeFile, { dateStr: '2026-12-13', error: 'Offline' });
  assert.equal(getPendingDmsQueue().length, 1);
  assert.equal(hasPendingDmsForDoc('doc-off-1'), true);
  assert.equal(idbStore.size, 1);

  const uploadedPaths = [];
  const docUpdates = [];
  const mockSb = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'uid-stash' } } } }) },
    storage: {
      from: () => ({
        upload: async (path) => { uploadedPaths.push(path); return { error: null }; }
      })
    }
  };
  const mockLedger = {
    updateDocumentDmsRef: async (docId, ref) => { docUpdates.push({ docId, ref }); return true; }
  };

  const flushed = await flushDmsQueue(mockSb, mockLedger);
  assert.equal(flushed.ok, 1);
  assert.equal(flushed.remaining, 0);
  assert.equal(uploadedPaths.length, 1);
  assert.ok(uploadedPaths[0].startsWith('uid-stash/2026/12/'));
  assert.equal(docUpdates[0].docId, 'doc-off-1');
  assert.equal(getPendingDmsQueue().length, 0);
}

// 5. Diagnose-Meldungen bei 401/403/404/400 (RLS & fehlendes Objekt)
{
  const e401 = formatStorageError({ status: 401, message: 'JWT expired' }, { bucket: 'dms-receipts', path: 'u1/2026/12/a.jpg' });
  assert.match(e401, /401/);
  const e403 = formatStorageError({ status: 403, message: 'new row violates row-level security policy' }, { bucket: 'dms-receipts', path: 'u1/2026/12/a.jpg' });
  assert.match(e403, /RLS|Policy/i);
  assert.match(e403, /dms-receipts/);
  const e404 = formatStorageError({ statusCode: '404', message: 'Object not found' }, { bucket: 'dms-receipts', path: 'u1/2026/12/a.jpg' });
  assert.match(e404, /404/);
  const e400 = formatStorageError({ status: 400, message: 'Invalid bucket' }, { bucket: 'bad-bucket', path: 'u1/x.jpg' });
  assert.match(e400, /400/);
}

// 6. fetchDmsBlobUrl: RLS-Blockade liefert klare Diagnosemeldung
{
  const sbRlsFail = {
    storage: {
      from: () => ({
        createSignedUrl: async () => ({ data: null, error: { status: 403, message: 'row-level security policy' } }),
        download: async () => ({ data: null, error: { status: 403, message: 'row-level security policy' } })
      })
    }
  };
  await assert.rejects(
    () => fetchDmsBlobUrl(sbRlsFail, { docId: 'd1', provider: 'supabase', bucket: 'dms-receipts', path: 'u1/2026/12/d1.jpg' }),
    /RLS|Policy/i
  );
}

// 7. Best-Effort-Lookup für Bestandsdaten ohne dms_ref
{
  const sbList = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'u-legacy' } } } }) },
    storage: {
      from: () => ({
        list: async (folder) => {
          assert.equal(folder, 'u-legacy/2026/12');
          return {
            data: [{ name: 'bon_7406_mueller.jpg', metadata: { mimetype: 'image/jpeg', size: 1234 } }],
            error: null
          };
        }
      })
    }
  };
  const found = await lookupDmsRefInStorage(sbList, { invoiceNumber: '7406', dateStr: '2026-12-23' });
  assert.ok(found);
  assert.equal(found.path, 'u-legacy/2026/12/bon_7406_mueller.jpg');
  assert.equal(found.bucket, 'dms-receipts');
}

// 8. fileHash bleibt in normalizeDmsRef erhalten
{
  const refWithHash = normalizeDmsRef({
    docId: 'stash_h_abc',
    provider: 'supabase',
    bucket: 'dms-receipts',
    path: 'u1/2026/12/stash_h_abc.jpg',
    fileHash: 'ABCDEF123456'
  });
  assert.equal(refWithHash.fileHash, 'abcdef123456');
}

console.log('stash dms: alle Tests ok');
