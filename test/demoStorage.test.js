// test/demoStorage.test.js – Unit-Tests für DemoStorage, demo-seed.json & Sandbox-Export (BL-19)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DemoStorage,
  isDemoMode,
  daysAgoToIso,
  isoToDaysAgo,
  hydrateSeed,
  exportSeed,
  DEMO_FLAG_KEY,
  DEMO_STATE_KEY
} from '../demoStorage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const seedPath = path.join(__dirname, '..', 'demo-seed.json');
const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  };
}

const baseDate = new Date(2026, 11, 13); // 2026-12-13

// 1. isDemoMode-Erkennung
assert.equal(isDemoMode({ search: '?demo=1' }, makeMemoryStorage()), true);
assert.equal(isDemoMode({ search: '?demo=0' }, makeMemoryStorage({ [DEMO_FLAG_KEY]: '1' })), false);
assert.equal(isDemoMode({ search: '' }, makeMemoryStorage({ [DEMO_FLAG_KEY]: '1' })), true);
assert.equal(isDemoMode({ search: '' }, makeMemoryStorage()), false);

// 2. Relativdatierung (daysAgo <-> ISO)
assert.equal(daysAgoToIso(0, baseDate), '2026-12-13');
assert.equal(daysAgoToIso(13, baseDate), '2026-11-30');
assert.equal(isoToDaysAgo('2026-11-30', baseDate), 13);
assert.equal(isoToDaysAgo('2026-12-13', baseDate), 0);

// 3. demo-seed.json Struktur & Ausgeglichenheit aller Belege
assert.equal(seed.seedVersion, 1);
assert.ok(seed.tables.fin_accounts.length >= 57, 'Mindestens 57 Konten erwartet');
const accIds = new Set(seed.tables.fin_accounts.map(a => a.id));
for (const reqId of ['1010', '1900', '2000', '3000', '4110', '4310', '4990']) {
  assert.ok(accIds.has(reqId), `Konto ${reqId} muss vorhanden sein`);
}
assert.ok(seed.tables.fin_cost_objects.some(c => c.type === 'INTERNAL_ORDER' && c.code === '10001'));
assert.ok(seed.tables.fin_documents.some(d => d.source === 'opening_balance'));
assert.ok(seed.tables.fin_documents.some(d => d.status === 'open'));

const itemsByDoc = new Map();
for (const it of seed.tables.fin_document_items) {
  if (!itemsByDoc.has(it.document_id)) itemsByDoc.set(it.document_id, []);
  itemsByDoc.get(it.document_id).push(it);
}
let hasSplitDoc = false;
for (const doc of seed.tables.fin_documents) {
  const docItems = itemsByDoc.get(doc.id) || [];
  assert.ok(docItems.length >= 2, `Beleg ${doc.id} braucht >= 2 Positionen`);
  if (docItems.length > 2) hasSplitDoc = true;
  const sum = docItems.reduce((s, it) => s + Number(it.amount), 0);
  assert.ok(Math.abs(sum) < 0.005, `Beleg ${doc.id} ist nicht ausgeglichen: ${sum}`);
}
assert.ok(hasSplitDoc, 'Mindestens ein Splitbeleg im Seed erwartet');

// 4. DemoStorage Queries, Embeds & Mutationen
const sessStore = makeMemoryStorage();
const demo = new DemoStorage(seed, { storage: sessStore, baseDate });

const { data: sessionRes } = await demo.auth.getSession();
assert.equal(sessionRes.session.user.email, 'demo@stash.local');

const { count: openCount } = await demo.from('fin_documents')
  .select('id', { count: 'exact', head: true })
  .eq('status', 'open');
assert.equal(openCount, 4);

const { data: docsWithEmbeds } = await demo.from('fin_documents')
  .select('*, fin_merchants(name), fin_document_items(*)')
  .neq('status', 'reversed')
  .order('posting_date', { ascending: false });
assert.equal(docsWithEmbeds.length, seed.tables.fin_documents.length);
assert.ok(Array.isArray(docsWithEmbeds[0].fin_document_items));

// !inner Join-Filter
const { data: activeCoItems } = await demo.from('fin_document_items')
  .select('cost_object_id, fin_documents!inner(status)')
  .not('cost_object_id', 'is', null)
  .neq('fin_documents.status', 'reversed');
assert.ok(activeCoItems.length > 0);

// 5. RPCs: fin_post_document, fin_reverse_document, fin_reclassify_document, fin_period_preview
const postRes = await demo.rpc('fin_post_document', {
  p_doc_date: '2026-12-12',
  p_posting_date: '2026-12-12',
  p_merchant_id: null,
  p_total_amount: 25.00,
  p_status: 'cleared',
  p_source: 'manual',
  p_raw_hash: 'test-hash-1',
  p_items: [
    { account_id: '1010', amount: -25.00, description: 'Test Ausgang' },
    { account_id: '4510', amount: 25.00, description: 'Test Essen' }
  ]
});
assert.equal(postRes.error, null);
assert.ok(postRes.data);

// Duplikat-Hash -> 23505
const dupRes = await demo.rpc('fin_post_document', {
  p_doc_date: '2026-12-12',
  p_posting_date: '2026-12-12',
  p_total_amount: 25.00,
  p_raw_hash: 'test-hash-1',
  p_items: [
    { account_id: '1010', amount: -25.00 },
    { account_id: '4510', amount: 25.00 }
  ]
});
assert.equal(dupRes.error?.code, '23505');

// Reklassifizierung eines offenen 4990-Belegs
const openDoc = docsWithEmbeds.find(d => d.status === 'open');
const reclassRes = await demo.rpc('fin_reclassify_document', {
  p_orig_doc_id: openDoc.id,
  p_bank_amount: openDoc.total_amount,
  p_notes: 'Reklassifiziert im Test',
  p_items: [
    { account_id: '1010', amount: -openDoc.total_amount, description: 'Bank' },
    { account_id: '4610', amount: openDoc.total_amount, description: 'Shopping' }
  ]
});
assert.equal(reclassRes.error, null);

const { count: openAfterReclass } = await demo.from('fin_documents')
  .select('id', { count: 'exact', head: true })
  .eq('status', 'open');
assert.equal(openAfterReclass, 3);

// Period Preview
const prevRes = await demo.rpc('fin_period_preview', { p_period: '2026-12' });
assert.equal(prevRes.error, null);
assert.ok(prevRes.data.expenses > 0);

// Auto-Nummerierung neuer Innenaufträge
const { data: newIo } = await demo.from('fin_cost_objects').insert({
  name: 'Test Auftrag',
  type: 'INTERNAL_ORDER',
  status: 'ACTIVE',
  parent_cost_object_id: '10000000-0000-4000-8000-000000000003'
}).select().single();
assert.equal(newIo.code, '10002');

// 6. Seed-Export: daysAgo-Rückrechnung & seedVersion-Bump
const exported = demo.exportTemplate(baseDate);
assert.equal(exported.seedVersion, 2);
assert.ok(exported.tables.fin_documents.every(d => typeof d.doc_date_days_ago === 'number' && !('doc_date' in d)));
const rehydrated = hydrateSeed(exported, baseDate);
assert.equal(rehydrated.seedVersion, 2);
assert.equal(rehydrated.tables.fin_documents.length, demo.getTable('fin_documents').length);

// 7. Reset stellt Ursprungszustand wieder her
demo.reset(baseDate);
assert.equal(demo.getTable('fin_documents').length, seed.tables.fin_documents.length);
assert.ok(sessStore.getItem(DEMO_STATE_KEY));

console.log('demoStorage: alle Tests ok');
