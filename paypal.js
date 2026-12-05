// Stash: PayPal-Aktivitätsbericht (CSV) einlesen und mit offenen Bankumsätzen (4990) abgleichen.
// DOM-/netzwerkfrei – im Browser global `FinPayPal`, in Node per require().
// ACHTUNG: Spaltennamen des PayPal-Exports sind aus dem Gedächtnis (de/en, mit Aliassen) – mit einer echten Datei gegenprüfen.
(function (root) {
  'use strict';

  const P = (typeof module !== 'undefined' && module.exports) ? require('./parse.js') : root.FinParse;

  const COLS = {
    date: ['Datum', 'Date'],
    name: ['Name'],
    type: ['Typ', 'Type'],
    status: ['Status'],
    currency: ['Währung', 'Currency'],
    net: ['Netto', 'Net'],
    gross: ['Brutto', 'Gross'],
    code: ['Transaktionscode', 'Transaction ID'],
    related: ['Zugehöriger Transaktionscode', 'Reference Txn ID'],
    item: ['Artikelbezeichnung', 'Item Title'],
    subject: ['Betreff', 'Subject'],
    note: ['Hinweis', 'Note']
  };
  // Buchungsarten, die keine Zahlung an/von einem Dritten sind (Umrechnung, Bankeinzug zum Aufladen, Einbehalt …)
  const SKIP_TYPE_RE = /umrechnung|conversion|bankgutschrift|bank deposit|einbehalt|\bhold\b|freigabe|release|auszahlung|withdrawal|autorisierung|authorization|abbuchung vom bankkonto|bank withdrawal/i;
  const DONE_RE = /abgeschlossen|completed|gebucht|cleared/i;

  const dayDiff = (a, b) => Math.abs(Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000;
  const clean = h => String(h || '').replace(/^﻿/, '').trim();

  function pick(o, key) {
    for (const k of COLS[key]) if (o[k] != null && String(o[k]).trim() !== '') return String(o[k]).trim();
    return '';
  }

  // rows = Array von Zeilen-Arrays (PapaParse ohne header-Option). Liefert Kopfzeilenposition oder -1.
  function findHeader(rows) {
    for (let i = 0; i < Math.min(rows.length, 30); i++) {
      const cells = rows[i].map(clean);
      if (COLS.code.some(c => cells.includes(c)) && (cells.includes('Brutto') || cells.includes('Gross') || cells.includes('Netto') || cells.includes('Net'))) return i;
    }
    return -1;
  }

  // Liefert { payments[], skipped, foreignCurrency }.
  // payment = { code, date, name, type, amount (netto, mit Vorzeichen), description, positions: [{ amount, description }] }
  function parseRows(rows) {
    const hi = findHeader(rows);
    if (hi < 0) throw new Error('Kein PayPal-Aktivitätsbericht erkannt (Spalte „Transaktionscode“ fehlt).');
    const header = rows[hi].map(clean);
    const objs = rows.slice(hi + 1)
      .filter(r => r.some(c => String(c).trim() !== ''))
      .map(r => { const o = {}; header.forEach((h, i) => { if (h) o[h] = r[i] == null ? '' : String(r[i]).trim(); }); return o; });

    let skipped = 0, foreignCurrency = 0;
    const all = [];
    for (const o of objs) {
      const date = P.parseDate(pick(o, 'date'));
      const amount = P.parseNumber(pick(o, 'net') || pick(o, 'gross'));
      const type = pick(o, 'type');
      if (!date || isNaN(amount) || amount === 0 || SKIP_TYPE_RE.test(type) || !DONE_RE.test(pick(o, 'status') || 'Abgeschlossen')) { skipped++; continue; }
      const cur = pick(o, 'currency');
      if (cur && cur !== 'EUR') { foreignCurrency++; continue; }
      const name = pick(o, 'name');
      const what = pick(o, 'item') || pick(o, 'subject') || pick(o, 'note');
      all.push({
        code: pick(o, 'code'), related: pick(o, 'related'), date, name, type, amount,
        description: P.stripSensitive([name, what].filter(Boolean).join(': ')).slice(0, 120)
      });
    }

    // Warenkorb-Zeilen: Kindzeilen mit „Zugehörigem Transaktionscode“ ersetzen die Gesamtposition, wenn ihre Summe passt.
    const byCode = new Map(all.filter(p => p.code).map(p => [p.code, p]));
    const children = new Map();
    for (const p of all) {
      const parent = p.related && byCode.get(p.related);
      if (parent && parent !== p && Math.sign(parent.amount) === Math.sign(p.amount)) {
        if (!children.has(parent.code)) children.set(parent.code, []);
        children.get(parent.code).push(p);
      }
    }
    const isChild = new Set([...children.values()].flat());
    const payments = [];
    for (const p of all) {
      if (isChild.has(p)) continue;
      const kids = children.get(p.code);
      const kidSum = kids ? kids.reduce((s, k) => s + k.amount, 0) : 0;
      const useKids = kids && Math.abs(kidSum - p.amount) < 0.005;
      payments.push({
        code: p.code, date: p.date, name: p.name, type: p.type, amount: p.amount, description: p.description,
        positions: useKids ? kids.map(k => ({ amount: k.amount, description: k.description }))
                           : [{ amount: p.amount, description: p.description }]
      });
      // Kindzeilen, deren Summe nicht passt, werden nicht als eigene Zahlung geführt (Gesamtposition bleibt maßgeblich)
    }
    return { payments, skipped, foreignCurrency };
  }

  // docs: [{ id, posting_date, amount (Bankseite, mit Vorzeichen), text (Händler + Verwendungszweck) }]
  // Greedy: je Zahlung der beste noch freie Bankumsatz (gleiches Vorzeichen, Betrag ±0,01 €, ≤ maxDays Tage; Treffer des Parameters hint (Standard „PayPal“) im Text bevorzugt).
  // ambiguous = es gab mehrere gleichwertige Kandidaten → Nutzer prüft selbst.
  function matchPayments(payments, docs, maxDays = 5, hint = /paypal/i) {
    const used = new Set();
    const matches = [], unmatched = [];
    const score = d => hint.test(d.text || '') ? 0 : 1;
    for (const p of [...payments].sort((a, b) => a.date.localeCompare(b.date))) {
      const cands = docs
        .filter(d => !used.has(d.id) && Math.sign(d.amount) === Math.sign(p.amount) &&
          Math.abs(d.amount - p.amount) <= 0.01 && dayDiff(d.posting_date, p.date) <= maxDays)
        .sort((a, b) => score(a) - score(b) || dayDiff(a.posting_date, p.date) - dayDiff(b.posting_date, p.date));
      if (!cands.length) { unmatched.push(p); continue; }
      used.add(cands[0].id);
      const best = cands[0];
      const ambiguous = cands.length > 1 && score(cands[1]) === score(best) &&
        dayDiff(cands[1].posting_date, p.date) === dayDiff(best.posting_date, p.date);
      matches.push({ payment: p, docId: best.id, ambiguous });
    }
    return { matches, unmatched };
  }

  const api = { parseRows, matchPayments, findHeader };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FinPayPal = api;
})(typeof window !== 'undefined' ? window : globalThis);
