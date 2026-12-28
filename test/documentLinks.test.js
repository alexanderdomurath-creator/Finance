'use strict';
const assert = require('node:assert/strict');
const DL = require('../documentLinks.js');

function doc(id, docDate, accountId, amount, extra = {}) {
  return {
    id,
    doc_number: extra.doc_number || `2026-${id}`,
    doc_date: docDate,
    posting_date: docDate,
    total_amount: Math.abs(amount),
    status: extra.status || 'cleared',
    source: extra.source || 'bank_csv',
    notes: extra.notes || null,
    created_at: extra.created_at || `${docDate}T10:00:00Z`,
    updated_at: extra.updated_at || null,
    fin_merchants: extra.merchant ? { name: extra.merchant } : null,
    fin_document_items: [
      { id: `${id}-1`, account_id: accountId, amount, description: extra.desc || 'Test' },
      { id: `${id}-2`, account_id: extra.counter || '1010', amount: -amount, description: extra.desc || 'Test' }
    ]
  };
}

// 1. Exakter Gegenbetrag
{
  const target = doc('A', '2026-10-10', '1310', -50, { source: 'manual', merchant: 'Ausgleich' });
  const exact = doc('B', '2026-09-25', '1310', 50, { merchant: 'Auslage Max' });
  const otherAcc = doc('C', '2026-09-25', '4200', 50, { merchant: 'Lebensmittel' });
  const reversed = doc('D', '2026-09-25', '1310', 50, { status: 'reversed', merchant: 'Storniert' });
  const farAway = doc('E', '2024-01-01', '1310', 50, { merchant: 'Alt' });

  const res = DL.findOriginCandidates(target, [target, exact, otherAcc, reversed, farAway]);
  assert.equal(res.accountId, '1310');
  assert.equal(res.targetAmount, -50);
  assert.equal(res.exact.length, 1);
  assert.equal(res.exact[0].doc.id, 'B');
  assert.equal(res.pairs.length, 0);
}

// 2. 2er-Kombination (Paar-Differenz): -106,50 + 120,00 = +13,50
{
  const target = doc('T1', '2026-11-15', '1310', 13.5, { source: 'manual', counter: '3900', merchant: 'Intern' });
  const d1 = doc('P1', '2026-10-01', '1310', -106.5, { merchant: 'Erstattung' });
  const d2 = doc('P2', '2026-10-03', '1310', 120.0, { merchant: 'Auslage Ticket' });
  const noise = doc('N1', '2026-10-05', '1310', 42.0, { merchant: 'Sonstiges' });

  const res = DL.findOriginCandidates(target, [target, d1, d2, noise]);
  assert.equal(res.exact.length, 0);
  assert.equal(res.pairs.length, 1);
  const pairIds = res.pairs[0].docs.map(d => d.id).sort();
  assert.deepEqual(pairIds, ['P1', 'P2']);
  assert.equal(res.pairs[0].sum, 13.5);
  assert.equal(res.pairs[0].matchKind, 'same');

  // Gegenläufiger Zielbetrag (-13,50) findet dasselbe Paar ebenfalls als 'opposite'
  const targetNeg = doc('T2', '2026-11-15', '1310', -13.5, { source: 'manual', counter: '3900', merchant: 'Intern' });
  const resNeg = DL.findOriginCandidates(targetNeg, [targetNeg, d1, d2, noise]);
  assert.equal(resNeg.pairs.length, 1);
  assert.equal(resNeg.pairs[0].matchKind, 'opposite');
}

// 3. Soft-Warning
{
  assert.equal(
    DL.needsContextSoftWarning({ source: 'manual', splits: [{ account_id: '1310' }], notes: '', hasLinks: false }).warn,
    true
  );
  assert.equal(
    DL.needsContextSoftWarning({ source: 'manual', splits: [{ account_id: '3900' }], notes: '', hasLinks: false }).warn,
    true
  );
  assert.equal(
    DL.needsContextSoftWarning({ source: 'manual', splits: [{ account_id: '1310' }], notes: 'Ausgleich Ticket', hasLinks: false }).warn,
    false
  );
  assert.equal(
    DL.needsContextSoftWarning({ source: 'manual', splits: [{ account_id: '1310' }], notes: '', hasLinks: true }).warn,
    false
  );
  assert.equal(
    DL.needsContextSoftWarning({ source: 'bank_csv', splits: [{ account_id: '1310' }], notes: '', hasLinks: false }).warn,
    false
  );
  assert.equal(
    DL.needsContextSoftWarning({ source: 'manual', splits: [{ account_id: '4200' }], notes: '', hasLinks: false }).warn,
    false
  );
}

// 4. shouldSuggestOriginSearch
{
  const manualNoLinks = doc('M1', '2026-11-15', '1310', 13.5, { source: 'manual' });
  assert.equal(DL.shouldSuggestOriginSearch(manualNoLinks, false), true);
  assert.equal(DL.shouldSuggestOriginSearch(manualNoLinks, true), false);
  const bank1310 = doc('B1', '2026-11-15', '1310', 13.5, { source: 'bank_csv' });
  assert.equal(DL.shouldSuggestOriginSearch(bank1310, false), true);
  const bank4200 = doc('B2', '2026-11-15', '4200', 13.5, { source: 'bank_csv' });
  assert.equal(DL.shouldSuggestOriginSearch(bank4200, false), false);
}

// 5. Suche nach BELNR, Text, Betrag, Datum
{
  const d1 = doc('S1', '2026-10-03', '1310', 120.0, { doc_number: '2026-0042', merchant: 'DB Fernverkehr', desc: 'ICE Berlin' });
  const d2 = doc('S2', '2026-10-04', '4200', 19.99, { doc_number: '2026-0043', merchant: 'REWE', desc: 'Einkauf' });
  assert.equal(DL.searchLinkCandidates('0042', [d1, d2]).length, 1);
  assert.equal(DL.searchLinkCandidates('120,00', [d1, d2])[0].id, 'S1');
  assert.equal(DL.searchLinkCandidates('04.10.2026', [d1, d2])[0].id, 'S2');
  assert.equal(DL.searchLinkCandidates('berlin', [d1, d2])[0].id, 'S1');
  assert.equal(DL.searchLinkCandidates('', [d1, d2], { excludeIds: new Set(['S1']) }).length, 1);
}

// 6. Audit-Metadaten
{
  const sameDay = doc('U1', '2026-10-03', '1310', 10, { created_at: '2026-10-03T10:00:00Z' });
  assert.equal(DL.formatAuditMeta(sameDay), '');
  const later = doc('U2', '2026-10-03', '1310', 10, { created_at: '2026-10-10T10:00:00Z', updated_at: '2026-10-12T15:30:00Z' });
  const txt = DL.formatAuditMeta(later);
  assert.match(txt, /Erstellt:/);
  assert.match(txt, /Geändert:/);
}

console.log('documentLinks.test.js OK');