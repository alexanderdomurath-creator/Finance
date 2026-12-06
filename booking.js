// Stash: Booking.com-Reisen (JSON/CSV-Export) einlesen und mit offenen Bankumsätzen (4990) abgleichen.
// DOM-/netzwerkfrei – im Browser global `FinBooking`, in Node per require().
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const P = isNode ? require('./parse.js') : root.FinParse;

  const BOOKING_HINT_RE = /\bbooking(?:\.com)?\b/i;
  const CANCELLED_RE = /^(?:cancelled|canceled|storniert|no-show)$/i;
  const ERROR_TEXT_RE = /fehler beim laden/i;

  const MONTHS = {
    jan: 1, january: 1, januar: 1,
    feb: 2, february: 2, februar: 2,
    mar: 3, march: 3, mär: 3, maerz: 3, märz: 3, mrz: 3,
    apr: 4, april: 4,
    may: 5, mai: 5,
    jun: 6, june: 6, juni: 6,
    jul: 7, july: 7, juli: 7,
    aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    oct: 10, october: 10, okt: 10, oktober: 10,
    nov: 11, november: 11,
    dec: 12, december: 12, dez: 12, dezember: 12
  };

  const clean = h => String(h || '').replace(/^\uFEFF/, '').trim();
  const pad2 = n => String(n).padStart(2, '0');

  function parseBookingDatePart(part, fallbackYear) {
    const m = String(part || '').trim().match(/^(\d{1,2})\s+([A-Za-zäöüÄÖÜ]+)\.?(?:\s+(\d{4}))?$/);
    if (!m) return null;
    const day = parseInt(m[1], 10);
    const mon = MONTHS[m[2].toLowerCase()];
    const year = m[3] ? parseInt(m[3], 10) : fallbackYear;
    if (!mon || day < 1 || day > 31 || !year) return null;
    return `${year}-${pad2(mon)}-${pad2(day)}`;
  }

  function parseDateRange(rangeStr, defaultYear) {
    const parts = String(rangeStr || '').split(/\s*[–-]\s*/);
    if (parts.length !== 2) return null;
    const endYearMatch = parts[1].match(/\b(\d{4})\b/);
    const year = endYearMatch ? parseInt(endYearMatch[1], 10) : defaultYear;
    const checkin = parseBookingDatePart(parts[0], year);
    const checkout = parseBookingDatePart(parts[1], year);
    if (!checkin || !checkout) return null;
    // Jahreswechsel ohne explizites Startjahr (z. B. "30 Dec – 2 Jan 2026")
    if (!/\b\d{4}\b/.test(parts[0]) && checkin > checkout) {
      const prevYear = year - 1;
      const fixed = parseBookingDatePart(parts[0], prevYear);
      if (fixed) return { checkin: fixed, checkout };
    }
    return { checkin, checkout };
  }

  function formatDeDate(iso) {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
  }

  function parseAmount(raw) {
    const s = String(raw || '').trim();
    if (!s) return NaN;
    if (s.includes(',') && s.includes('.')) {
      return s.lastIndexOf(',') > s.lastIndexOf('.')
        ? parseFloat(s.replace(/\./g, '').replace(',', '.'))
        : parseFloat(s.replace(/,/g, ''));
    }
    if (s.includes(',')) {
      return /,\d{1,2}$/.test(s) ? parseFloat(s.replace(',', '.')) : parseFloat(s.replace(/,/g, ''));
    }
    return parseFloat(s);
  }

  // Entfernt das Booking.com-Kopfbanner ("Bookings & Trips...Find a booking") vor den Einzelbuchungen.
  function stripBanner(rawText) {
    const s = String(rawText || '').trim();
    const m = s.match(/(?:Find a booking|Buchung finden)/i);
    return m ? s.slice(m.index + m[0].length).trim() : s;
  }

  function cleanMiddleCity(middle) {
    return String(middle || '')
      .replace(/^\d+\s*(?:rooms?|zimmer)\s*/i, '')
      .trim();
  }

  const MONTH_TOKEN = '(?:Jan(?:uary|uar)?|Feb(?:ruary|ruar)?|Mar(?:ch)?|Mär(?:z)?|Maerz|Mrz|Apr(?:il)?|May|Mai|Jun(?:e|i)?|Jul(?:y|i)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Okt(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|Dez(?:ember)?)\\.?';
  const DATE_PART_RE = `\\d{1,2}\\s+${MONTH_TOKEN}(?:\\s+\\d{4})?`;
  const BOOKING_ITEM_RE = new RegExp(
    `(.+?)(${DATE_PART_RE}\\s*[–-]\\s*${DATE_PART_RE})(.*?)(Completed|Cancelled|Canceled|Confirmed|Upcoming|No-show|Abgeschlossen|Storniert|Bestätigt|Bevorstehend)\\s*(€|EUR|\\$|USD|£|GBP|CHF)\\s*(\\d+(?:[.,]\\d{1,2})?)(?:\\s*(?:Request invoice|Rechnung anfordern|Rate your stay|Aufenthalt bewerten))*`,
    'gi'
  );

  function parseRawBookings(rawText, url, defaultYear) {
    const body = stripBanner(rawText);
    if (!body || ERROR_TEXT_RE.test(body)) return { items: [], skipped: 0, foreignCurrency: 0 };

    const items = [];
    let skipped = 0;
    let foreignCurrency = 0;

    BOOKING_ITEM_RE.lastIndex = 0;
    let m;
    while ((m = BOOKING_ITEM_RE.exec(body)) !== null) {
      const hotel = P.stripSensitive(m[1].trim()).slice(0, 100);
      const dates = parseDateRange(m[2], defaultYear);
      const city = P.stripSensitive(cleanMiddleCity(m[3])).slice(0, 60);
      const status = m[4].trim();
      const curr = m[5].toUpperCase();
      const val = parseAmount(m[6]);

      if (CANCELLED_RE.test(status) || !dates || isNaN(val) || val <= 0) {
        skipped++;
        continue;
      }
      if (curr !== '€' && curr !== 'EUR') {
        foreignCurrency++;
        skipped++;
        continue;
      }

      const amount = -Number(val.toFixed(2));
      const period = `${formatDeDate(dates.checkin)}–${formatDeDate(dates.checkout)}`;
      const desc = [hotel, city].filter(Boolean).join(' · ') + ` (${period})`;
      items.push({
        code: `${dates.checkin}|${hotel}`,
        date: dates.checkin,
        checkout: dates.checkout,
        hotel,
        city,
        name: hotel || 'Booking.com',
        type: 'Booking.com',
        amount,
        description: desc.slice(0, 200),
        url: url || '',
        positions: [{ amount, description: desc.slice(0, 200) }]
      });
    }

    return { items, skipped, foreignCurrency };
  }

  function parseEntries(entries, opts = {}) {
    const defaultYear = opts.defaultYear || new Date().getFullYear();
    const payments = [];
    let skipped = 0;
    let foreignCurrency = 0;
    const seen = new Set();

    for (const e of entries) {
      if (!e || typeof e !== 'object') continue;
      const rawText = e.rawText ?? e.buchungsdetails ?? e.Buchungsdetails ?? '';
      const url = e.url ?? e.link ?? e.Link ?? '';
      if (!rawText || ERROR_TEXT_RE.test(rawText)) {
        skipped++;
        continue;
      }
      const res = parseRawBookings(rawText, url, defaultYear);
      skipped += res.skipped;
      foreignCurrency += res.foreignCurrency;
      for (const p of res.items) {
        const key = `${p.date}|${p.amount.toFixed(2)}|${p.hotel.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        payments.push(p);
      }
    }

    payments.sort((a, b) => a.date.localeCompare(b.date));
    return { payments, skipped, foreignCurrency };
  }

  function findHeader(rows) {
    for (let i = 0; i < Math.min(rows.length, 30); i++) {
      const lc = rows[i].map(c => clean(c).toLowerCase());
      if (lc.includes('reise') && lc.includes('buchungsdetails')) return i;
    }
    return -1;
  }

  function parseRows(rows, opts = {}) {
    const hi = findHeader(rows);
    if (hi < 0) throw new Error('Kein Booking.com-Export erkannt (Spalten „Reise“ / „Buchungsdetails“ fehlen).');
    const header = rows[hi].map(h => clean(h).toLowerCase());
    const idx = name => header.indexOf(name);
    const entries = [];
    for (const r of rows.slice(hi + 1)) {
      if (!r.some(c => String(c).trim() !== '')) continue;
      entries.push({
        trip: idx('reise') >= 0 ? r[idx('reise')] : '',
        tripDate: idx('zeitraum') >= 0 ? r[idx('zeitraum')] : '',
        url: idx('link') >= 0 ? r[idx('link')] : '',
        rawText: idx('buchungsdetails') >= 0 ? r[idx('buchungsdetails')] : ''
      });
    }
    return parseEntries(entries, opts);
  }

  function isBookingJson(input) {
    try {
      const data = typeof input === 'string' ? JSON.parse(input) : input;
      if (!Array.isArray(data) || !data.length) return false;
      return data.some(x => x && typeof x === 'object' && 'rawText' in x && ('trip' in x || /booking\.com/i.test(String(x.url || ''))));
    } catch {
      return false;
    }
  }

  function parseJson(input, opts = {}) {
    const data = typeof input === 'string' ? JSON.parse(input) : input;
    if (!Array.isArray(data)) throw new Error('Ungültiges Booking.com-JSON (Array erwartet).');
    return parseEntries(data, opts);
  }

  function dayDiffSigned(a, b) {
    return Math.round((new Date(a) - new Date(b)) / 86400000);
  }

  function hasHotelMatch(text, hotel) {
    const hay = String(text || '').toLowerCase();
    const words = String(hotel || '').toLowerCase().split(/[^a-z0-9äöüß]+/).filter(w => w.length >= 4 && !/^(hotel|hostel|apartments?|guesthouse|pension|haus|garni)$/.test(w));
    return words.some(w => hay.includes(w));
  }

  // Abgleich mit offenen Bankumsätzen (4990):
  // Zahlungen können beim Buchen (bis 180 Tage vor Check-in) oder vor Ort (bis 14 Tage nach Check-out) belastet werden.
  function matchPayments(payments, docs) {
    const used = new Set();
    const matches = [], unmatched = [];

    for (const p of [...payments].sort((a, b) => a.date.localeCompare(b.date))) {
      const checkout = p.checkout || p.date;
      const inWideWindow = d => {
        const beforeCheckin = dayDiffSigned(p.date, d.posting_date); // > 0 wenn Bankdatum vor Check-in
        const afterCheckout = dayDiffSigned(d.posting_date, checkout); // > 0 wenn Bankdatum nach Check-out
        return beforeCheckin <= 180 && afterCheckout <= 14;
      };

      const amountHits = docs.filter(d =>
        !used.has(d.id) &&
        Math.sign(d.amount) === Math.sign(p.amount) &&
        Math.abs(d.amount - p.amount) <= 0.01 &&
        inWideWindow(d)
      );

      // Bevorzuge Treffer mit "booking" oder Hotelname im Banktext; sonst engeres Zeitfenster (±7 Tage um Check-in/out)
      const hinted = amountHits
        .filter(d => BOOKING_HINT_RE.test(d.text || '') || hasHotelMatch(d.text, p.hotel))
        .sort((a, b) => Math.abs(dayDiffSigned(a.posting_date, p.date)) - Math.abs(dayDiffSigned(b.posting_date, p.date)));

      const tight = amountHits
        .filter(d => Math.abs(dayDiffSigned(d.posting_date, p.date)) <= 7 || Math.abs(dayDiffSigned(d.posting_date, checkout)) <= 7)
        .sort((a, b) => Math.abs(dayDiffSigned(a.posting_date, p.date)) - Math.abs(dayDiffSigned(b.posting_date, p.date)));

      const cands = hinted.length ? hinted : tight;
      if (!cands.length) {
        unmatched.push(p);
        continue;
      }

      used.add(cands[0].id);
      const best = cands[0];
      const bestDist = Math.abs(dayDiffSigned(best.posting_date, p.date));
      const ambiguous = cands.length > 1 &&
        Math.abs(dayDiffSigned(cands[1].posting_date, p.date)) === bestDist;
      matches.push({ payment: p, docId: best.id, ambiguous });
    }

    return { matches, unmatched };
  }

  const api = { findHeader, parseRows, isBookingJson, parseJson, matchPayments };
  if (isNode) module.exports = api;
  else root.FinBooking = api;
})(typeof window !== 'undefined' ? window : globalThis);
