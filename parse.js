// Finance: reine Parser-/Matching-Logik (ohne DOM, ohne Netzwerk) – im Browser global `FinParse`, in Node per require().
(function (root) {
  'use strict';

  // ---------- Hilfsfunktionen ----------
  function parseNumber(s) {
    if (typeof s === 'number') return s;
    let t = String(s == null ? '' : s).replace(/[€\s+]/g, '');
    if (!t) return NaN;
    const hasC = t.includes(','), hasD = t.includes('.');
    if (hasC && hasD) {
      // letztes Trennzeichen ist das Dezimaltrennzeichen
      if (t.lastIndexOf(',') > t.lastIndexOf('.')) t = t.replace(/\./g, '').replace(',', '.');
      else t = t.replace(/,/g, '');
    } else if (hasC) t = t.replace(',', '.');
    return Number(t);
  }

  function parseDate(s) {
    const t = String(s || '').trim();
    let m = t.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/);
    if (m) {
      const y = m[3].length === 2 ? '20' + m[3] : m[3];
      return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    }
    m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
  }

  function dayDiff(a, b) {
    return Math.abs(Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000;
  }

  // ---------- Datenschutz: sensible Metadaten vor dem Upload entfernen ----------
  const IBAN_RE = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?\b/g;
  const REF_RE = /\b(?:Mandatsreferenz|Mandatsref|MREF|Gl[aä]ubiger-?ID|CRED|EREF|Kundenreferenz|KREF|End-to-End-Ref(?:erenz)?)\s*[:+.]?\s*\S+/gi;
  function stripSensitive(text) {
    return String(text || '').replace(IBAN_RE, '').replace(REF_RE, '').replace(/\s+/g, ' ').trim();
  }

  // ---------- Profile ----------
  // headerKeys: Spalten, an denen Kopfzeile und Profil erkannt werden (DKB stellt Metazeilen vor die Kopfzeile).
  const PROFILES = {
    dkb_giro: {
      label: 'DKB Girokonto', accountType: 'giro', headerKeys: ['Buchungsdatum', 'Zahlungsempfänger*in'],
      map(o) {
        if (/vorgemerkt/i.test(o['Status'] || '')) return null;      // nur gebuchte Umsätze
        const amount = parseNumber(o['Betrag (€)']);
        const d = parseDate(o['Buchungsdatum']);
        if (!d || isNaN(amount)) return null;
        const cp = amount < 0 ? o['Zahlungsempfänger*in'] : o['Zahlungspflichtige*r'];
        return { tx: { booking_date: d, amount, counterparty: cp || '', purpose: o['Verwendungszweck'] || '' } };
      }
    },
    dkb_visa: {
      label: 'DKB Visa-Kreditkarte', accountType: 'card', headerKeys: ['Belegdatum', 'Beschreibung'],
      map(o) {
        if (/vorgemerkt/i.test(o['Status'] || '')) return null;
        const amount = parseNumber(o['Betrag (€)']);
        const d = parseDate(o['Belegdatum']);
        if (!d || isNaN(amount)) return null;
        return { tx: { booking_date: d, amount, counterparty: o['Beschreibung'] || '', purpose: '' } };
      }
    },
    // ACHTUNG: Spaltennamen des TR-Exports sind aus dem Gedächtnis – mit einer echten Datei gegenprüfen.
    trade_republic: {
      label: 'Trade Republic (Export)', accountType: 'depot', headerKeys: ['transaction_id', 'category'],
      map(o) {
        const cat = String(o.category || '').toUpperCase();
        const type = String(o.type || '').toUpperCase();
        const d = parseDate(o.date || String(o.datetime || '').slice(0, 10));
        const amount = parseNumber(o.amount);
        if (!d) return null;
        const ref = 'tr:' + (o.transaction_id || '');
        const kindMap = { BUY: 'buy', SELL: 'sell', DIVIDEND: 'dividend' };
        const kind = kindMap[type] || (cat === 'TRADING' && /TRANSFER/.test(type) ? (parseNumber(o.shares) < 0 ? 'transfer_out' : 'transfer_in') : null);
        if (kind && o.symbol) {
          let qty = Math.abs(parseNumber(o.shares) || 0);
          if (kind === 'sell' || kind === 'transfer_out') qty = -qty;
          if (kind === 'dividend') qty = 0;
          return { event: { isin: String(o.symbol).trim(), name: o.name || '', event_date: d, kind, quantity: qty,
            amount: isNaN(amount) ? 0 : amount, fee: Math.abs(parseNumber(o.fee) || 0), tax: Math.abs(parseNumber(o.tax) || 0), ref } };
        }
        if (isNaN(amount)) return null;
        // Verrechnungskonto-Bewegung (Einzahlung, Karte, Zinsen …)
        return { tx: { booking_date: d, amount, counterparty: o.name || type, purpose: o.description || '', ref } };
      }
    }
    // dkb_depot: wird ergänzt, sobald eine Beispieldatei des DKB-Depots vorliegt.
  };

  function cleanHeader(h) { return String(h || '').replace(/^﻿/, '').trim(); }

  // rows = Array von Zeilen-Arrays (PapaParse ohne header-Option). Liefert { profileId, objects } oder null.
  function detectProfile(rows) {
    for (let i = 0; i < Math.min(rows.length, 30); i++) {
      const cells = rows[i].map(cleanHeader);
      for (const [id, p] of Object.entries(PROFILES)) {
        if (p.headerKeys.every(k => cells.includes(k))) return { profileId: id, headerIndex: i, header: cells };
      }
    }
    return null;
  }

  function toObjects(rows, headerIndex, header) {
    return rows.slice(headerIndex + 1)
      .filter(r => r.some(c => String(c).trim() !== ''))
      .map(r => { const o = {}; header.forEach((h, i) => { if (h) o[h] = r[i] == null ? '' : String(r[i]).trim(); }); return o; });
  }

  // ---------- Hash (Duplikatschutz) ----------
  async function sha256Hex(s) {
    const buf = await (root.crypto || globalThis.crypto).subtle.digest('SHA-256', new TextEncoder().encode(s));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  // Zwei identische Buchungen am selben Tag (2 × Kaffee 3,50 €) bekommen einen Zähler im Hash, damit keine verloren geht.
  async function addHashes(items, keyFn) {
    const seen = new Map();
    for (const it of items) {
      const key = it.ref ? it.ref : keyFn(it);
      const n = (seen.get(key) || 0) + 1;
      seen.set(key, n);
      it.raw_hash = await sha256Hex(it.ref ? key : `${key}|${n}`);
    }
    return items;
  }
  const txKey = t => [t.booking_date, t.amount.toFixed(2), t.counterparty.toLowerCase(), t.purpose.toLowerCase()].join('|');
  const evKey = e => [e.event_date, e.kind, e.isin, e.quantity, e.amount].join('|');

  // ---------- Stufe 2: Umbuchungen ----------
  const TRANSFER_RE = /trade republic|kreditkartenabrechnung|visa.{0,20}abrechnung|abrechnung.{0,20}visa|umbuchung|eigen(?:e[rn]?)? (?:konto|übertrag)|dkb.{0,10}(?:depot|visa)/i;
  function looksLikeTransfer(tx) { return TRANSFER_RE.test(`${tx.counterparty} ${tx.purpose}`); }

  // Gegenbuchungen auf zwei Konten (−x / +x, ≤ 4 Tage) paaren. txs: {id, account_id, booking_date, amount}
  function pairTransfers(txs, maxDays = 4) {
    const outs = txs.filter(t => t.amount < 0).sort((a, b) => a.booking_date.localeCompare(b.booking_date));
    const ins = txs.filter(t => t.amount > 0);
    const used = new Set(), pairs = [];
    for (const o of outs) {
      const m = ins.find(i => !used.has(i.id) && i.account_id !== o.account_id &&
        Math.abs(i.amount + o.amount) < 0.005 && dayDiff(i.booking_date, o.booking_date) <= maxDays);
      if (m) { used.add(m.id); pairs.push([o.id, m.id]); }
    }
    return pairs;
  }

  // Depotübertrag: transfer_out (Menge < 0) im alten Depot ↔ transfer_in (> 0) im neuen, gleiche ISIN und Stückzahl.
  function pairDepotTransfers(events, maxDays = 14) {
    const outs = events.filter(e => e.kind === 'transfer_out');
    const ins = events.filter(e => e.kind === 'transfer_in');
    const used = new Set(), pairs = [];
    for (const o of outs) {
      const m = ins.find(i => !used.has(i.id) && i.isin === o.isin && i.account_id !== o.account_id &&
        Math.abs(i.quantity + o.quantity) < 1e-6 && dayDiff(i.event_date, o.event_date) <= maxDays);
      if (m) { used.add(m.id); pairs.push([o.id, m.id]); }
    }
    return pairs;
  }

  // ---------- Gesamtablauf ----------
  // Liefert { profileId, transactions[], events[], skipped } – bereinigt und mit raw_hash.
  async function parseRows(rows, forcedProfileId) {
    const det = detectProfile(rows);
    if (!det) throw new Error('Format nicht erkannt – keine bekannte Kopfzeile gefunden.');
    const profileId = forcedProfileId || det.profileId;
    const prof = PROFILES[profileId];
    const objs = toObjects(rows, det.headerIndex, det.header);
    const transactions = [], events = [];
    let skipped = 0;
    for (const o of objs) {
      const r = prof.map(o);
      if (!r) { skipped++; continue; }
      if (r.tx) {
        const t = r.tx;
        t.counterparty = stripSensitive(t.counterparty);
        t.purpose = stripSensitive(t.purpose);
        t.is_transfer = looksLikeTransfer(t);
        transactions.push(t);
      } else events.push(r.event);
    }
    await addHashes(transactions, txKey);
    await addHashes(events, evKey);
    return { profileId, transactions, events, skipped };
  }

  const api = { PROFILES, parseNumber, parseDate, stripSensitive, detectProfile, parseRows, looksLikeTransfer, pairTransfers, pairDepotTransfers };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FinParse = api;
})(typeof window !== 'undefined' ? window : globalThis);
