// Stash: Deutsche-Bahn-Reisen (CSV/JSON-Export) einlesen, Auftragsnummern erkennen und mit Bankumsätzen abgleichen.
// DOM-/netzwerkfrei – im Browser global `FinBahn`, in Node per require().
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const P = isNode ? require('./parse.js') : root.FinParse;
  const PP = isNode ? require('./paypal.js') : root.FinPayPal;

  const DB_HINT_RE = /\b(db\s*(vertrieb|fernverkehr|regio|mobility|bahn)?|deutsche\s*bahn|bahn\.de)\b/i;
  const EXPLICIT_ORDER_RE = /(?:auftrag(?:snummer|snr\.?|s-?nr\.?)?|a-?nr\.?)\s*[:#]?\s*([A-Z0-9]{9,12})\b/i;
  const TOKEN_12_RE = /\b([A-Z0-9]{12})\b/g;
  const CANCELLED_RE = /storniert|cancel|abgebrochen|erstattet/i;

  const COLS = {
    order: ['auftragsnummer', 'auftragsnr', 'auftrag', 'buchungsnummer', 'order id', 'orderid', 'order number', 'order'],
    date: ['reisedatum', 'buchungsdatum', 'abfahrt', 'abfahrtszeit', 'abfahrt_datum', 'startzeit', 'startdatum', 'beginn', 'hinreise', 'datum', 'date', 'departure', 'departure_date', 'departure_time'],
    amount: ['gesamtpreis', 'fahrpreis', 'ticketpreis', 'betrag', 'betrag (eur)', 'preis', 'preis (eur)', 'summe', 'total', 'total_price', 'amount', 'price'],
    currency: ['währung', 'waehrung', 'currency'],
    route: ['strecke', 'verbindung', 'route', 'titel', 'title', 'beschreibung', 'description'],
    origin: ['start', 'von', 'abfahrtsbahnhof', 'origin', 'from'],
    destination: ['ziel', 'nach', 'ankunftsbahnhof', 'destination', 'to'],
    status: ['status']
  };

  const clean = h => String(h || '').replace(/^\uFEFF/, '').trim();
  const isDbText = text => DB_HINT_RE.test(String(text || ''));
  const parseFlexDate = s => {
    const raw = String(s || '').trim();
    if (!raw) return '';
    const d = P.parseDate(raw);
    if (d) return d;
    const m = raw.match(/\b(\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.(?:\d{4}|\d{2}))\b/);
    if (m) return P.parseDate(m[1]) || '';
    const head = raw.split(/[\sT,]+/)[0];
    return P.parseDate(head) || '';
  };

  function pickDate(o) {
    for (const k of COLS.date) {
      if (o[k] == null || String(o[k]).trim() === '') continue;
      const d = parseFlexDate(o[k]);
      if (d) return d;
    }
    return '';
  }

  // Erkennt 9–12-stellige DB-Auftragsnummern nur im DB-Kontext (sonst null).
  function extractOrderNumber(text) {
    const raw = String(text || '');
    if (!isDbText(raw)) return null;
    const explicit = EXPLICIT_ORDER_RE.exec(raw);
    if (explicit) return explicit[1].toUpperCase();

    const upper = raw.toUpperCase();
    for (const m of upper.matchAll(TOKEN_12_RE)) {
      const code = m[1];
      // Mindestens eine Ziffer, keine IBAN/SEPA-Referenz direkt davor
      if (!/\d/.test(code)) continue;
      const before = upper.slice(Math.max(0, m.index - 10), m.index);
      if (/(?:IBAN|EREF|MREF|CRED|KREF|SVWZ)[\s:+]*$/.test(before)) continue;
      if (/^DE\d{10}$/.test(code)) continue;
      return code;
    }
    return null;
  }

  function pick(o, key) {
    for (const k of COLS[key]) if (o[k] != null && String(o[k]).trim() !== '') return String(o[k]).trim();
    return '';
  }

  function findHeader(rows) {
    for (let i = 0; i < Math.min(rows.length, 30); i++) {
      const lc = rows[i].map(c => clean(c).toLowerCase());
      const hasOrder = COLS.order.some(c => lc.includes(c));
      const hasDetail = COLS.date.some(c => lc.includes(c)) ||
        COLS.amount.some(c => lc.includes(c)) ||
        COLS.route.some(c => lc.includes(c)) ||
        (COLS.origin.some(c => lc.includes(c)) && COLS.destination.some(c => lc.includes(c)));
      if (hasOrder && hasDetail) return i;
    }
    return -1;
  }

  function buildRoute(route, origin, dest, orderId) {
    const r = P.stripSensitive(route || '').trim();
    if (r) return r.slice(0, 140);
    const o = P.stripSensitive(origin || '').trim();
    const d = P.stripSensitive(dest || '').trim();
    if (o && d) return `${o} → ${d}`.slice(0, 140);
    return (o || d || `DB-Reise ${orderId}`).slice(0, 140);
  }

  function makePayment({ orderId, date, amount, description }) {
    const amt = (typeof amount === 'number' && !isNaN(amount) && amount !== 0)
      ? -Math.abs(Number(amount.toFixed(2)))
      : 0;
    const desc = `${description}${orderId ? ` (Auftrag ${orderId})` : ''}`.slice(0, 160);
    return {
      code: orderId || `${date}-${desc.slice(0, 20)}`,
      orderId: orderId || '',
      date,
      name: 'Deutsche Bahn',
      type: 'DB-Reise',
      amount: amt,
      description: desc,
      positions: [{ amount: amt, description: desc }],
      noAmount: amt === 0
    };
  }

  function parseRows(rows) {
    const hi = findHeader(rows);
    if (hi < 0) throw new Error('Kein DB-Reiseexport erkannt (Spalte „Auftragsnummer“ fehlt).');
    const header = rows[hi].map(c => clean(c).toLowerCase());
    const objs = rows.slice(hi + 1)
      .filter(r => r.some(c => String(c).trim() !== ''))
      .map(r => {
        const o = {};
        header.forEach((h, i) => { if (h) o[h] = r[i] == null ? '' : String(r[i]).trim(); });
        return o;
      });

    let skipped = 0, foreignCurrency = 0;
    const payments = [];
    for (const o of objs) {
      if (CANCELLED_RE.test(pick(o, 'status'))) { skipped++; continue; }
      const cur = pick(o, 'currency');
      if (cur && cur.toUpperCase() !== 'EUR') { foreignCurrency++; continue; }
      const orderId = pick(o, 'order').toUpperCase();
      const date = pickDate(o);
      const rawAmt = pick(o, 'amount');
      const amount = rawAmt ? Math.abs(P.parseNumber(rawAmt)) : 0;
      if ((!orderId && !date) || (rawAmt && isNaN(amount))) { skipped++; continue; }
      const description = buildRoute(pick(o, 'route'), pick(o, 'origin'), pick(o, 'destination'), orderId);
      payments.push(makePayment({ orderId, date: date || '', amount, description }));
    }
    payments.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    return { payments, skipped, foreignCurrency };
  }

  function extractPrice(obj) {
    const p = obj.gesamtpreis ?? obj.betrag ?? obj.preis ?? obj.totalPrice ?? obj.price ?? obj.amount ?? obj.total;
    if (p == null) return 0;
    if (typeof p === 'number') return Math.abs(p);
    if (typeof p === 'string') {
      const n = P.parseNumber(p);
      return isNaN(n) ? 0 : Math.abs(n);
    }
    if (typeof p === 'object') {
      const cur = p.waehrung || p.currency || 'EUR';
      if (String(cur).toUpperCase() !== 'EUR') return NaN;
      const val = p.betrag ?? p.amount ?? p.value;
      if (typeof val === 'number') return Math.abs(val);
      const n = P.parseNumber(val);
      return isNaN(n) ? 0 : Math.abs(n);
    }
    return 0;
  }

  function extractStation(v) {
    if (!v) return '';
    if (typeof v === 'string') return v;
    return v.name || v.bahnhof || v.station || '';
  }

  function parseJson(input) {
    const data = typeof input === 'string' ? JSON.parse(input) : input;
    const list = Array.isArray(data) ? data
      : (data?.auftraege || data?.orders || data?.reisen || data?.reiseketten || data?.items || (data && typeof data === 'object' ? [data] : null));
    if (!Array.isArray(list) || !list.length) {
      throw new Error('Keine DB-Reisedaten in der JSON-Datei gefunden.');
    }

    let skipped = 0, foreignCurrency = 0;
    const payments = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') { skipped++; continue; }
      const status = String(item.status || item.auftragsstatus || '');
      if (CANCELLED_RE.test(status)) { skipped++; continue; }
      const cur = String(item.waehrung || item.currency || '');
      if (cur && cur.toUpperCase() !== 'EUR') { foreignCurrency++; continue; }

      const orderId = String(item.auftragsnummer || item.auftragsNr || item.auftrag || item.orderId || item.orderNumber || item.id || '').trim().toUpperCase();
      const rawDate = item.reisedatum || item.buchungsdatum || item.abfahrt || item.departure || item.date || item.createdAt || '';
      const date = parseFlexDate(rawDate);
      const amount = extractPrice(item);
      if (isNaN(amount)) { foreignCurrency++; continue; }
      if (!orderId && !date) { skipped++; continue; }

      const origin = extractStation(item.start || item.von || item.abfahrtsbahnhof || item.origin);
      const dest = extractStation(item.ziel || item.nach || item.ankunftsbahnhof || item.destination);
      const route = item.strecke || item.route || item.titel || item.title || item.bezeichnung || item.description || '';
      const description = buildRoute(route, origin, dest, orderId);
      payments.push(makePayment({ orderId, date, amount, description }));
    }
    payments.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    return { payments, skipped, foreignCurrency };
  }

  // Primär Abgleich über Auftragsnummer im Banktext, danach Fallback über Betrag & Datum (wie PayPal/Amazon).
  function matchPayments(payments, docs, maxDays = 7, hint = DB_HINT_RE) {
    const used = new Set();
    const matches = [], rest = [];

    for (const p of payments) {
      if (p.orderId) {
        const needle = p.orderId.toUpperCase();
        const hit = docs.find(d => !used.has(d.id) && String(d.text || '').toUpperCase().includes(needle));
        if (hit) {
          used.add(hit.id);
          matches.push({ payment: p, docId: hit.id, ambiguous: false });
          continue;
        }
      }
      rest.push(p);
    }

    const withAmount = rest.filter(p => p.amount !== 0 && p.date);
    const withoutAmount = rest.filter(p => p.amount === 0 || !p.date);
    const remainingDocs = docs.filter(d => !used.has(d.id));
    const fallback = PP.matchPayments(withAmount, remainingDocs, maxDays, hint);

    return {
      matches: [...matches, ...fallback.matches],
      unmatched: [...fallback.unmatched, ...withoutAmount]
    };
  }

  const api = { extractOrderNumber, isDbText, findHeader, parseRows, parseJson, matchPayments };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FinBahn = api;
})(typeof window !== 'undefined' ? window : globalThis);
