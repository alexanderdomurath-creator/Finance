// Stash: Myprotein-Bestellverlauf (Tampermonkey-CSV) einlesen und mit offenen Bankumsätzen (4990) abgleichen.
// DOM-/netzwerkfrei – im Browser global `FinMyprotein`, in Node per require(). Liefert Zahlungen im selben Format wie paypal.js.
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const P = isNode ? require('./parse.js') : root.FinParse;
  const PP = isNode ? require('./paypal.js') : root.FinPayPal;

  const CANCELLED_RE = /storniert|cancel|abgebrochen/i;
  const META_RE = /^(?:marken|brand|volumen|volume|bereich|category|menge|qty|quantity|status)\s*:/i;
  const PRICE_RE = /^(-?\d[\d.,]*)\s*€$/;
  const HEADER_IGNORE_RE = /^artikel in deiner bestellung$/i;

  const clean = h => String(h || '').replace(/^\uFEFF/, '').trim();

  function findHeader(rows) {
    for (let i = 0; i < Math.min(rows.length, 30); i++) {
      const lc = rows[i].map(c => clean(c).toLowerCase());
      if (lc.includes('bestellnummer') && lc.includes('gesamtbetrag') && lc.includes('artikel')) return i;
    }
    return -1;
  }

  // Zerlegt den „ | “-getrennten Artikelblock aus dem Tampermonkey-Export in Einzelpositionen.
  function parseItemsBlock(raw, total) {
    const tokens = String(raw || '').split(/\s*\|\s*/).map(t => t.trim()).filter(Boolean);
    const items = [];
    let title = '';
    let qty = 1;

    for (const tok of tokens) {
      if (HEADER_IGNORE_RE.test(tok)) continue;
      const qtyMatch = /^menge\s*:\s*(\d+)/i.exec(tok);
      if (qtyMatch) {
        qty = Math.max(1, parseInt(qtyMatch[1], 10) || 1);
        continue;
      }
      if (META_RE.test(tok)) continue;

      const priceMatch = PRICE_RE.exec(tok);
      if (priceMatch) {
        const price = P.parseNumber(priceMatch[1]);
        const name = P.stripSensitive(title || 'Myprotein-Artikel').slice(0, 100);
        if (!isNaN(price) && price > 0) {
          items.push({
            amount: -Number(price.toFixed(2)),
            description: (qty > 1 ? `${qty}× ` : '') + name
          });
        }
        title = '';
        qty = 1;
        continue;
      }

      if (!title) title = tok;
    }

    // Falls ein Artikel ohne Preis übrig blieb (z. B. geändertes Layout)
    if (title && !items.length) {
      const name = P.stripSensitive(title).slice(0, 100);
      items.push({ amount: -Number(total.toFixed(2)), description: (qty > 1 ? `${qty}× ` : '') + name });
    }

    if (!items.length) {
      return [{ amount: -Number(total.toFixed(2)), description: 'Myprotein-Bestellung' }];
    }

    // Versandkosten / Rabatt-Differenz zur Gesamtsumme als eigene Position ergänzen, damit der Split exakt aufgeht
    const itemsSum = items.reduce((s, it) => s + Math.abs(it.amount), 0);
    const diff = Number((total - itemsSum).toFixed(2));
    if (Math.abs(diff) >= 0.01) {
      items.push({
        amount: -diff,
        description: diff > 0 ? 'Versandkosten' : 'Rabatt / Gutschrift'
      });
    }
    return items;
  }

  function parseRows(rows) {
    const hi = findHeader(rows);
    if (hi < 0) throw new Error('Kein Myprotein-Bestellverlauf erkannt (Spalten „Bestellnummer“ / „Gesamtbetrag“ / „Artikel“ fehlen).');

    const header = rows[hi].map(h => clean(h).toLowerCase());
    const col = name => header.indexOf(name);
    let skipped = 0;
    const payments = [];

    for (const r of rows.slice(hi + 1)) {
      if (!r.some(c => String(c).trim() !== '')) continue;
      const get = name => (col(name) >= 0 && r[col(name)] != null ? String(r[col(name)]).trim() : '');

      const orderId = get('bestellnummer');
      const date = P.parseDate(get('datum'));
      const total = P.parseNumber(get('gesamtbetrag'));
      const status = get('status');
      if (!orderId || !date || isNaN(total) || total <= 0 || CANCELLED_RE.test(status)) {
        skipped++;
        continue;
      }

      const positions = parseItemsBlock(get('artikel'), total);
      const amount = -Number(total.toFixed(2));
      payments.push({
        code: orderId,
        orderId,
        date,
        name: 'Myprotein',
        type: 'Myprotein-Bestellung',
        amount,
        description: positions.map(p => p.description).join(' · ').slice(0, 200),
        positions,
        shipments: 1
      });
    }

    payments.sort((a, b) => a.date.localeCompare(b.date));
    return { payments, skipped, foreignCurrency: 0 };
  }

  function matchPayments(payments, docs, maxDays = 7) {
    return PP.matchPayments(payments, docs, maxDays, /myprotein|thg|the hut/i);
  }

  const api = { parseRows, matchPayments, findHeader };
  if (isNode) module.exports = api; else root.FinMyprotein = api;
})(typeof window !== 'undefined' ? window : globalThis);
