// detailProviders.js – Einheitliches Provider-Registry & Format-Erkennung für Detail-Exporte (PayPal, Amazon, Myprotein, DB, Booking.com).
// DOM-/netzwerkfrei – im Browser global `FinDetailProviders`, in Node per require().
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;

  function getProviders() {
    const pp = isNode ? require('./paypal.js') : root.FinPayPal;
    const az = isNode ? require('./amazon.js') : root.FinAmazon;
    const mp = isNode ? require('./myprotein.js') : root.FinMyprotein;
    const db = isNode ? require('./bahn.js') : root.FinBahn;
    const bk = isNode ? require('./booking.js') : root.FinBooking;

    return [
      {
        id: 'booking',
        label: 'Booking.com',
        mod: bk,
        canParseJson: (trimmed, mod) => Boolean(mod?.isBookingJson?.(trimmed)),
        parseJson: (trimmed, mod) => mod.parseJson(trimmed),
        findHeader: (rows, mod) => (mod?.findHeader ? mod.findHeader(rows) : -1),
        parseRows: (rows, mod) => mod.parseRows(rows),
        matchPayments: (payments, docs, mod) => mod.matchPayments(payments, docs)
      },
      {
        id: 'bahn',
        label: 'Deutsche Bahn',
        mod: db,
        canParseJson: (_trimmed, mod) => Boolean(mod?.parseJson),
        parseJson: (trimmed, mod) => mod.parseJson(trimmed),
        findHeader: (rows, mod) => (mod?.findHeader ? mod.findHeader(rows) : -1),
        parseRows: (rows, mod) => mod.parseRows(rows),
        matchPayments: (payments, docs, mod) => mod.matchPayments(payments, docs)
      },
      {
        id: 'paypal',
        label: 'PayPal',
        mod: pp,
        findHeader: (rows, mod) => (mod?.findHeader ? mod.findHeader(rows) : -1),
        parseRows: (rows, mod) => mod.parseRows(rows),
        matchPayments: (payments, docs, mod) => mod.matchPayments(payments, docs)
      },
      {
        id: 'myprotein',
        label: 'Myprotein',
        mod: mp,
        findHeader: (rows, mod) => (mod?.findHeader ? mod.findHeader(rows) : -1),
        parseRows: (rows, mod) => mod.parseRows(rows),
        matchPayments: (payments, docs, mod) => mod.matchPayments(payments, docs)
      },
      {
        id: 'amazon',
        label: 'Amazon',
        mod: az,
        findHeader: (rows, mod) => (mod?.findHeader ? mod.findHeader(rows) : -1),
        parseRows: (rows, mod) => mod.parseRows(rows),
        matchPayments: (payments, docs, mod) => mod.matchPayments(payments, docs)
      }
    ];
  }

  function detectAndParse(rawText, fileName = '', papa = null) {
    const text = String(rawText || '').replace(/^\uFEFF/, '');
    const trimmed = text.trim();
    const providers = getProviders();
    const isJson = String(fileName || '').toLowerCase().endsWith('.json') || trimmed.startsWith('{') || trimmed.startsWith('[');

    if (isJson) {
      const jsonOrder = ['booking', 'bahn'];
      for (const id of jsonOrder) {
        const p = providers.find(x => x.id === id);
        if (p && p.mod && p.canParseJson && p.canParseJson(trimmed, p.mod)) {
          return {
            providerId: p.id,
            label: p.label,
            mod: p.mod,
            provider: p,
            parsed: p.parseJson(trimmed, p.mod)
          };
        }
      }
      throw new Error('JSON-Detail-Export nicht erkannt.');
    }

    const parser = papa || (!isNode ? root.Papa : null);
    if (!parser || typeof parser.parse !== 'function') {
      throw new Error('Detail-Abgleichsmodul nicht geladen.');
    }
    const parseCsv = (delimiter) => parser.parse(text, delimiter ? { skipEmptyLines: true, delimiter } : { skipEmptyLines: true }).data;
    const candidates = [undefined, ';', ','];
    const csvOrder = ['paypal', 'myprotein', 'booking', 'amazon', 'bahn'];
    for (const delim of candidates) {
      const rows = parseCsv(delim);
      if (!rows || !rows.length) continue;
      for (const id of csvOrder) {
        const p = providers.find(x => x.id === id);
        if (p && p.mod && p.findHeader(rows, p.mod) >= 0) {
          return {
            providerId: p.id,
            label: p.label,
            mod: p.mod,
            provider: p,
            parsed: p.parseRows(rows, p.mod)
          };
        }
      }
    }
    throw new Error('Weder PayPal-, Amazon-, Myprotein-, DB- noch Booking.com-Export erkannt.');
  }

  const api = { getProviders, detectAndParse };
  if (isNode) module.exports = api;
  else root.FinDetailProviders = api;
})(typeof window !== 'undefined' ? window : globalThis);
