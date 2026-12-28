// Stash: Amazon-Bestellverlauf (Datenexport „Meine Daten anfordern“, Retail.OrderHistory CSV) einlesen und mit offenen Bankumsätzen (4990) abgleichen.
// DOM-/netzwerkfrei – im Browser global `FinAmazon`, in Node per require(). Liefert Zahlungen im selben Format wie paypal.js.
// ACHTUNG: Spaltennamen des Exports sind aus dem Gedächtnis (en, einige de-Aliasse) – mit einer echten Datei gegenprüfen.
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const P = isNode ? require('./parse.js') : root.FinParse;
  const PP = isNode ? require('./paypal.js') : root.FinPayPal;

  const COLS = {
    order: ['order id', 'bestellnummer'],
    orderDate: ['order date', 'bestelldatum'],
    shipDate: ['ship date', 'versanddatum'],
    currency: ['currency', 'währung'],
    total: ['total owed', 'gesamtbetrag', 'total price'],
    subtotal: ['shipment item subtotal'],
    tax: ['shipment item subtotal tax'],
    product: ['product name', 'produktname', 'description'],
    qty: ['quantity', 'anzahl'],
    status: ['order status', 'bestellstatus']
  };
  const CANCELLED_RE = /cancel|storniert|abgebrochen/i;
  const ORDER_ID_RE = /\b((?:D\d{2}|\d{3})-\d{7}-\d{7})\b/i;

  function extractOrderNumber(text) {
    const m = ORDER_ID_RE.exec(String(text || ''));
    return m ? m[1].toUpperCase() : null;
  }

  function orderUrl(orderId) {
    const id = String(orderId || '').trim();
    return id ? `https://www.amazon.de/gp/your-account/order-details?orderID=${encodeURIComponent(id)}` : '';
  }

  const clean = h => String(h || '').replace(/^﻿/, '').trim();
  function pick(o, key) {
    for (const k of COLS[key]) if (o[k] != null && String(o[k]).trim() !== '') return String(o[k]).trim();
    return '';
  }

  function findHeader(rows) {
    for (let i = 0; i < Math.min(rows.length, 30); i++) {
      const lc = rows[i].map(c => clean(c).toLowerCase());
      if (COLS.order.some(c => lc.includes(c)) && COLS.product.some(c => lc.includes(c)) &&
          (COLS.total.some(c => lc.includes(c)) || lc.includes('unit price'))) return i;
      if (lc.includes('order id') && lc.includes('items') && lc.includes('total')) return i;
    }
    return -1;
  }

  // Format der Browser-Erweiterung „Amazon Order History Reporter“: eine Zeile je Bestellung
  // (order id, items, date, total, payments …). Keine Einzelpreise → bei mehreren Artikeln bleiben die Beträge leer (unsplit).
  // Bankdatum aus „payments“ („Visa …: 2025-11-26: €27.41; “), sonst Bestelldatum.
  function parseReporter(rows, hi) {
    const header = rows[hi].map(h => clean(h).toLowerCase());
    const col = n => header.indexOf(n);
    let skipped = 0;
    const payments = [];
    for (const r of rows.slice(hi + 1)) {
      if (!r.some(c => String(c).trim() !== '')) continue;
      const get = n => (col(n) >= 0 && r[col(n)] != null ? String(r[col(n)]).trim() : '');
      const orderId = get('order id');
      const total = P.parseNumber(get('total'));
      const orderDate = P.parseDate(get('date'));
      if (!orderId || isNaN(total) || total <= 0 || !orderDate) { skipped++; continue; }
      const m = /(\d{4}-\d{2}-\d{2}):\s*€?\s*([\d.,]+)/.exec(get('payments'));
      const date = m && Math.abs(P.parseNumber(m[2]) - total) < 0.01 ? m[1] : orderDate;
      const items = get('items').split(/;\s*/).map(s => P.stripSensitive(s).slice(0, 100)).filter(Boolean);
      if (!items.length) items.push('Amazon-Bestellung');
      const amount = -Number(total.toFixed(2));
      const single = items.length === 1;
      payments.push({
        code: orderId, orderId, date, name: 'Amazon', type: 'Amazon-Bestellung', amount,
        description: items.join(' · ').slice(0, 200),
        positions: items.map(d => ({ amount: single ? amount : 0, description: d })),
        shipments: 1, unsplit: !single
      });
    }
    payments.sort((a, b) => a.date.localeCompare(b.date));
    return { payments, skipped, foreignCurrency: 0 };
  }

  // Liefert { payments[], skipped, foreignCurrency }. Eine Zahlung = eine Lieferung (Bestellnummer + Versanddatum),
  // Betrag negativ (Ausgabe). payment = { code, date, name, type, amount, description, positions, orderId, shipments }
  function parseRows(rows) {
    const hi = findHeader(rows);
    if (hi < 0) throw new Error('Kein Amazon-Bestellverlauf erkannt (Spalten „Order ID“ / „Product Name“ fehlen).');
    const lc = rows[hi].map(c => clean(c).toLowerCase());
    if (lc.includes('items') && !lc.includes('product name') && !lc.includes('description')) return parseReporter(rows, hi);
    const header = lc;
    const objs = rows.slice(hi + 1)
      .filter(r => r.some(c => String(c).trim() !== ''))
      .map(r => { const o = {}; header.forEach((h, i) => { if (h) o[h] = r[i] == null ? '' : String(r[i]).trim(); }); return o; });

    let skipped = 0, foreignCurrency = 0;
    const groups = new Map();
    for (const o of objs) {
      const orderId = pick(o, 'order');
      const orderDate = P.parseDate(pick(o, 'orderDate'));
      const qty = parseInt(pick(o, 'qty'), 10) || 1;
      let amount = P.parseNumber(pick(o, 'total'));
      if (isNaN(amount)) amount = P.parseNumber(pick(o, 'subtotal')) + (P.parseNumber(pick(o, 'tax')) || 0);
      if (isNaN(amount)) {
        const up = P.parseNumber(o['unit price']);
        if (!isNaN(up)) amount = up * qty;
      }
      if (!orderId || /^=/.test(orderId) || isNaN(amount) || amount <= 0 || CANCELLED_RE.test(pick(o, 'status'))) { skipped++; continue; }
      const cur = pick(o, 'currency');
      if (cur && cur !== 'EUR') { foreignCurrency++; continue; }
      // Lieferdatum; ohne Versand (z. B. „Not Available“) das Bestelldatum
      const date = P.parseDate(pick(o, 'shipDate')) || orderDate;
      if (!date) { skipped++; continue; }
      const name = P.stripSensitive(pick(o, 'product')).slice(0, 100);
      const key = orderId + '|' + date;
      if (!groups.has(key)) groups.set(key, { orderId, date, items: [] });
      groups.get(key).items.push({ amount: -amount, description: (qty > 1 ? qty + '× ' : '') + name });
    }

    const payments = [...groups.values()].map(g => {
      const total = g.items.reduce((s, i) => s + i.amount, 0);
      return {
        code: g.orderId, orderId: g.orderId, date: g.date, name: 'Amazon', type: 'Amazon-Lieferung',
        amount: Number(total.toFixed(2)),
        description: g.items.map(i => i.description).join(' · ').slice(0, 200),
        positions: g.items.map(i => ({ amount: Number(i.amount.toFixed(2)), description: i.description })),
        shipments: 1
      };
    }).sort((a, b) => a.date.localeCompare(b.date));
    return { payments, skipped, foreignCurrency };
  }

  function dayDiff(a, b) {
    const ta = Date.parse(a), tb = Date.parse(b);
    return Number.isFinite(ta) && Number.isFinite(tb) ? Math.round(Math.abs(ta - tb) / 86400000) : Infinity;
  }

  function toCents(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 100) : NaN;
  }

  // Pass 1: Direkter Summen-Abgleich über die Amazon-Bestellnummer im Banktext
  // (unabhängig vom 7-Tage-Fenster, solange Vorzeichen und Betrag ±0,01 € passen).
  function matchByOrderId(payments, docs, usedDocs) {
    const matches = [], unmatched = [];
    const docOrders = new Map(docs.map(d => [d.id, extractOrderNumber(d.text)]));
    for (const p of [...payments].sort((a, b) => a.date.localeCompare(b.date))) {
      const oid = extractOrderNumber(p.orderId) || String(p.orderId || '').trim().toUpperCase();
      if (!oid) { unmatched.push(p); continue; }
      const matchAmt = p.bankAmount != null ? p.bankAmount : p.amount;
      const cands = docs
        .filter(d => !usedDocs.has(d.id) && docOrders.get(d.id) === oid &&
          Math.sign(d.amount) === Math.sign(matchAmt) && Math.abs(d.amount - matchAmt) <= 0.01)
        .sort((a, b) => dayDiff(a.posting_date, p.date) - dayDiff(b.posting_date, p.date));
      if (!cands.length) { unmatched.push(p); continue; }
      const best = cands[0];
      usedDocs.add(best.id);
      const ambiguous = cands.length > 1 &&
        dayDiff(cands[1].posting_date, p.date) === dayDiff(best.posting_date, p.date);
      matches.push({ payment: p, docId: best.id, ambiguous });
    }
    return { matches, unmatched };
  }

  // Pass 2: Einzelpositions-/Teilabbuchungs-Abgleich über übereinstimmende order id im Banktext.
  // Ordnet Positionen mit exakter Cent-Übereinstimmung direkt den passenden offenen Bankbuchungen zu,
  // ohne bereits vergebene CSV-Positionen doppelt zuzuweisen.
  function matchPartialByOrderId(payments, docs, usedDocs) {
    const matches = [], unmatched = [];
    const docOrders = new Map(docs.map(d => [d.id, extractOrderNumber(d.text)]));
    for (const p of [...payments].sort((a, b) => a.date.localeCompare(b.date))) {
      const oid = extractOrderNumber(p.orderId) || String(p.orderId || '').trim().toUpperCase();
      const positions = Array.isArray(p.positions) ? p.positions : [];
      if (!oid || p.unsplit || positions.length < 2) { unmatched.push(p); continue; }
      const orderDocs = docs
        .filter(d => !usedDocs.has(d.id) && docOrders.get(d.id) === oid)
        .sort((a, b) => dayDiff(a.posting_date, p.date) - dayDiff(b.posting_date, p.date) ||
          String(a.posting_date || '').localeCompare(String(b.posting_date || '')));
      if (!orderDocs.length) { unmatched.push(p); continue; }

      const usedPos = new Set();
      let matchedAny = false;
      for (const d of orderDocs) {
        if (usedDocs.has(d.id)) continue;
        const dc = toCents(d.amount);
        if (!Number.isFinite(dc) || dc === 0) continue;
        const candIdxs = [];
        for (let i = 0; i < positions.length; i++) {
          if (usedPos.has(i)) continue;
          const pc = toCents(positions[i].amount);
          if (Number.isFinite(pc) && pc !== 0 && Math.sign(dc) === Math.sign(pc) && Math.abs(dc - pc) === 0) {
            candIdxs.push(i);
          }
        }
        if (!candIdxs.length) continue;
        const idx = candIdxs[0];
        const pos = positions[idx];
        usedPos.add(idx);
        usedDocs.add(d.id);
        matchedAny = true;
        const amt = Number(pos.amount.toFixed(2));
        const desc = pos.description || p.description || 'Amazon-Artikel';
        const remainingSameDocs = orderDocs.filter(x => !usedDocs.has(x.id) && toCents(x.amount) === dc).length;
        const ambiguous = candIdxs.length > 1 && candIdxs.length - 1 > remainingSameDocs;
        matches.push({
          payment: {
            code: p.code || p.orderId,
            orderId: p.orderId,
            date: p.date,
            name: p.name || 'Amazon',
            type: 'Amazon-Teillieferung',
            amount: amt,
            description: desc,
            positions: [{ amount: amt, description: desc }],
            shipments: 1,
            partial: true,
            orderTotal: p.amount
          },
          docId: d.id,
          ambiguous,
          matchMode: 'order_id_partial'
        });
      }

      if (!matchedAny) {
        unmatched.push(p);
      } else if (usedPos.size < positions.length) {
        const rest = positions.filter((_, i) => !usedPos.has(i));
        const restTotal = Number(rest.reduce((s, x) => s + x.amount, 0).toFixed(2));
        unmatched.push({
          ...p,
          amount: restTotal,
          description: rest.map(x => x.description).join(' · ').slice(0, 200),
          positions: rest
        });
      }
    }
    return { matches, unmatched };
  }

  const SHIPPING_ACCOUNT_ID = '4615';
  const SHIPPING_DESC = 'Versandkosten (Amazon-Differenz)';
  const DEFAULT_MAX_SHIPPING_DIFF = 15.00;
  const DEFAULT_MAX_DISCOUNT_DIFF = 50.00;
  const DEFAULT_MAX_DISCOUNT_RATIO = 0.35;

  const fmtEurAbs = cents => (Math.abs(cents) / 100).toFixed(2).replace('.', ',');

  // Pass 3: Differenz-Abgleich über übereinstimmende order id im Banktext (beide Richtungen auf Cent-Basis):
  // - Fall A (diff > 0, <= maxShippingDiff): Versandkosten-Split automatisch auf Konto 4615 ergänzen.
  // - Fall B (diff < 0, |diff| <= sum * 0.5 und <= maxDiscountDiff): Rabatt/Promotion anteilig direkt abziehen.
  function matchDiffByOrderId(payments, docs, usedDocs, opts = {}) {
    const maxShipCents = toCents(opts.maxShippingDiff != null ? opts.maxShippingDiff : DEFAULT_MAX_SHIPPING_DIFF);
    const maxDiscCents = toCents(opts.maxDiscountDiff != null ? opts.maxDiscountDiff : DEFAULT_MAX_DISCOUNT_DIFF);
    const maxDiscRatio = Number.isFinite(Number(opts.maxDiscountRatio)) ? Number(opts.maxDiscountRatio) : DEFAULT_MAX_DISCOUNT_RATIO;
    const docOrders = new Map(docs.map(d => [d.id, extractOrderNumber(d.text)]));
    const byOrder = new Map();
    const passthrough = [];
    for (const p of [...payments].sort((a, b) => a.date.localeCompare(b.date))) {
      const oid = extractOrderNumber(p.orderId) || String(p.orderId || '').trim().toUpperCase();
      const positions = Array.isArray(p.positions) ? p.positions : [];
      if (!oid || p.unsplit || !positions.length || positions.some(x => !Number.isFinite(toCents(x.amount)) || toCents(x.amount) === 0)) {
        passthrough.push(p);
        continue;
      }
      if (!byOrder.has(oid)) byOrder.set(oid, []);
      byOrder.get(oid).push(p);
    }

    const matches = [], unmatched = [...passthrough];
    for (const [oid, list] of byOrder.entries()) {
      const itemsCentsSigned = list.reduce((s, p) => s + p.positions.reduce((ps, pos) => ps + toCents(pos.amount), 0), 0);
      const sign = itemsCentsSigned < 0 ? -1 : 1;
      const itemsCentsAbs = Math.abs(itemsCentsSigned);
      const maxAllowedDiscCents = Math.min(maxDiscCents, Math.floor(itemsCentsAbs * maxDiscRatio));
      const refDate = list[list.length - 1].date;
      const orderDocs = docs
        .filter(d => !usedDocs.has(d.id) && docOrders.get(d.id) === oid)
        .filter(d => {
          const dc = toCents(d.amount);
          if (!Number.isFinite(dc) || dc === 0 || Math.sign(dc) !== sign) return false;
          const diffCents = Math.abs(dc) - itemsCentsAbs;
          if (diffCents > 0) return Number.isFinite(maxShipCents) && maxShipCents > 0 && diffCents <= maxShipCents;
          if (diffCents < 0) return Number.isFinite(maxAllowedDiscCents) && maxAllowedDiscCents > 0 && Math.abs(diffCents) <= maxAllowedDiscCents;
          return false;
        })
        .sort((a, b) => {
          const da = dayDiff(a.posting_date, refDate);
          const db = dayDiff(b.posting_date, refDate);
          if (da !== db) return da - db;
          return Math.abs(Math.abs(toCents(a.amount)) - itemsCentsAbs) - Math.abs(Math.abs(toCents(b.amount)) - itemsCentsAbs);
        });

      if (!orderDocs.length) { unmatched.push(...list); continue; }
      const best = orderDocs[0];
      usedDocs.add(best.id);
      const bankCentsAbs = Math.abs(toCents(best.amount));
      const diffCents = bankCentsAbs - itemsCentsAbs;
      const basePositions = list.flatMap(p => p.positions.map(pos => ({
        amount: Number(Number(pos.amount).toFixed(2)),
        description: pos.description,
        ...(pos.account_id ? { account_id: pos.account_id } : {}),
        ...(pos.cost_object_id ? { cost_object_id: pos.cost_object_id } : {})
      })));
      const ambiguous = orderDocs.length > 1;

      if (diffCents > 0) {
        // Fall A: Versandkosten-Differenz auf 4615
        const diffEur = Number((diffCents / 100).toFixed(2));
        const mainCostObjectId = (basePositions.find(pos => pos.cost_object_id) || {}).cost_object_id || '';
        const shippingPos = {
          amount: Number(((sign * diffCents) / 100).toFixed(2)),
          description: SHIPPING_DESC,
          account_id: SHIPPING_ACCOUNT_ID,
          ...(mainCostObjectId ? { cost_object_id: mainCostObjectId } : {}),
          isShippingDiff: true
        };
        matches.push({
          payment: {
            code: list[0].code || list[0].orderId,
            orderId: list[0].orderId,
            date: refDate,
            name: list[0].name || 'Amazon',
            type: 'Amazon-Bestellung',
            amount: Number(((sign * bankCentsAbs) / 100).toFixed(2)),
            description: list.map(p => p.description).join(' · ').slice(0, 200),
            positions: [...basePositions, shippingPos],
            shipments: list.length,
            shippingDiff: diffEur,
            itemsSubtotal: Number(((sign * itemsCentsAbs) / 100).toFixed(2))
          },
          docId: best.id,
          ambiguous,
          matchMode: 'order_id_shipping'
        });
      } else {
        // Fall B: Rabatt / Promotion – anteilig direkt von den Positionen abziehen (Rundungsrest auf größte Position)
        const absDiscCents = Math.abs(diffCents);
        const posAbs = basePositions.map(pos => Math.abs(toCents(pos.amount)));
        const shares = posAbs.map(c => Math.min(c, Math.round(absDiscCents * (c / itemsCentsAbs))));
        let largestIdx = 0;
        for (let i = 1; i < posAbs.length; i++) if (posAbs[i] > posAbs[largestIdx]) largestIdx = i;
        const remainder = absDiscCents - shares.reduce((s, x) => s + x, 0);
        if (remainder !== 0) shares[largestIdx] = Math.min(posAbs[largestIdx], Math.max(0, shares[largestIdx] + remainder));
        const discPositions = basePositions.map((pos, i) => {
          const share = shares[i];
          const newAmt = Number(((sign * (posAbs[i] - share)) / 100).toFixed(2));
          const memo = share > 0 ? ` (inkl. -${fmtEurAbs(share)} € Rabatt/Promotion)` : '';
          return {
            ...pos,
            amount: newAmt,
            description: `${pos.description || ''}${memo}`.trim()
          };
        });
        const discEur = Number((absDiscCents / 100).toFixed(2));
        matches.push({
          payment: {
            code: list[0].code || list[0].orderId,
            orderId: list[0].orderId,
            date: refDate,
            name: list[0].name || 'Amazon',
            type: 'Amazon-Bestellung',
            amount: Number(((sign * bankCentsAbs) / 100).toFixed(2)),
            description: discPositions.map(p => p.description).join(' · ').slice(0, 200),
            positions: discPositions,
            shipments: list.length,
            discountDiff: discEur,
            itemsSubtotal: Number(((sign * itemsCentsAbs) / 100).toFixed(2))
          },
          docId: best.id,
          ambiguous,
          matchMode: 'order_id_discount'
        });
      }
    }
    return { matches, unmatched };
  }

  // Wie paypal.matchPayments, aber mit Amazon-Besonderheiten (Multi-Pass):
  // 1) Direkter Summen-Match über Bestellnummer im Banktext (auch > 7 Tage Abstand),
  // 2) Einzelpositions-/Teilabbuchungs-Match über Bestellnummer (exakte Cent-Übereinstimmung),
  // 3) Differenz-Match über Bestellnummer (Versandkosten > 0 auf 4615 / Rabatt < 0 anteilig abziehen),
  // 4) sonst Zeitfenster 7 Tage mit „Amazon“ im Bankumsatz bevorzugt.
  // Lieferungen, die einzeln keinen Bankumsatz finden, werden je Bestellung zusammengefasst und nochmals versucht
  // (Amazon bucht Teillieferungen manchmal als eine Summe ab).
  function matchPayments(payments, docs, maxDays = 7, opts = {}) {
    const hint = /amazon|amzn/i;
    const usedDocs = new Set();
    const byIdFirst = matchByOrderId(payments, docs, usedDocs);
    const partialById = matchPartialByOrderId(byIdFirst.unmatched, docs.filter(d => !usedDocs.has(d.id)), usedDocs);
    const diffById = matchDiffByOrderId(partialById.unmatched, docs.filter(d => !usedDocs.has(d.id)), usedDocs, opts);
    const first = PP.matchPayments(diffById.unmatched, docs.filter(d => !usedDocs.has(d.id)), maxDays, hint);
    for (const m of first.matches) usedDocs.add(m.docId);

    const byOrder = new Map();
    for (const p of first.unmatched) {
      if (!byOrder.has(p.orderId)) byOrder.set(p.orderId, []);
      byOrder.get(p.orderId).push(p);
    }
    const combined = [], stillUnmatched = [];
    for (const list of byOrder.values()) {
      if (list.length < 2) { stillUnmatched.push(...list); continue; }
      combined.push({
        code: list[0].orderId, orderId: list[0].orderId, date: list[list.length - 1].date, name: 'Amazon',
        type: 'Amazon-Bestellung', amount: Number(list.reduce((s, p) => s + p.amount, 0).toFixed(2)),
        description: list.map(p => p.description).join(' · ').slice(0, 200),
        positions: list.flatMap(p => p.positions), shipments: list.length, parts: list
      });
    }
    const byIdSecond = matchByOrderId(combined, docs.filter(d => !usedDocs.has(d.id)), usedDocs);
    const second = PP.matchPayments(byIdSecond.unmatched, docs.filter(d => !usedDocs.has(d.id)), maxDays, hint);
    for (const p of second.unmatched) stillUnmatched.push(...p.parts);
    return {
      matches: [...byIdFirst.matches, ...partialById.matches, ...diffById.matches, ...first.matches, ...byIdSecond.matches, ...second.matches]
        .sort((a, b) => a.payment.date.localeCompare(b.payment.date)),
      unmatched: stillUnmatched.sort((a, b) => a.date.localeCompare(b.date))
    };
  }

  const api = { parseRows, matchPayments, findHeader, extractOrderNumber, orderUrl };
  if (isNode) module.exports = api; else root.FinAmazon = api;
})(typeof window !== 'undefined' ? window : globalThis);
