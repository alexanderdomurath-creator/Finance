// Stash: reine Parser-/Matching-Logik (ohne DOM, ohne Netzwerk) – im Browser global `FinParse`, in Node per require().
(function (root) {
  'use strict';

  // ---------- Hilfsfunktionen ----------
  function parseNumber(s) {
    if (typeof s === 'number') return s;
    let t = String(s == null ? '' : s)
      .replace(/[\u2212\u2013\u2014]/g, '-')
      .replace(/[€\s+]/g, '');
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

  function shiftDate(isoDate, deltaDays) {
    const ms = Date.parse(isoDate + 'T00:00:00Z');
    if (!Number.isFinite(ms)) return isoDate;
    return new Date(ms + deltaDays * 86400000).toISOString().slice(0, 10);
  }

  function validIsoDate(y, m, d) {
    if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  /**
   * Extrahiert das eigentliche Transaktionsdatum aus dem Verwendungszweck
   * (z. B. "2026-11-28T14:23", "28.11.2026", "28.11.26", "28.11. 14:23", "28/11/2026").
   * Wenn referenceDate (Buchungsdatum) übergeben wird, werden nur Daten <= referenceDate
   * innerhalb von maxDaysBefore (Standard: 45 Tage) berücksichtigt.
   */
  function extractPurposeDate(text, referenceDate = null, maxDaysBefore = 45) {
    const src = String(text || '');
    if (!src) return null;
    const ref = referenceDate ? parseDate(referenceDate) : null;
    const refYear = ref ? Number(ref.slice(0, 4)) : null;
    const cands = [];
    const addCand = (date, hasTime) => {
      if (!date) return;
      if (ref) {
        if (date > ref) return;
        if (dayDiff(date, ref) > maxDaysBefore) return;
      }
      cands.push({ date, hasTime: Boolean(hasTime) });
    };

    // 1. ISO-Datum (optional mit Uhrzeit): 2026-11-28, 2026-11-28T14:23:10
    for (const m of src.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}:\d{2})(?::\d{2})?)?(?!\d)/g)) {
      addCand(validIsoDate(Number(m[1]), Number(m[2]), Number(m[3])), m[4]);
    }
    // 2. Deutsches Datum mit 2- oder 4-stelligem Jahr: 28.11.2026, 28.11.26
    for (const m of src.matchAll(/(?<!\d)(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})(?:\s+(\d{1,2}[:.]\d{2}))?(?!\d)/g)) {
      const yRaw = Number(m[3]);
      const y = m[3].length === 2 ? 2000 + yRaw : yRaw;
      addCand(validIsoDate(y, Number(m[2]), Number(m[1])), m[4]);
    }
    // 3. Slash-Datum: 28/11/2026, 28/11/26
    for (const m of src.matchAll(/(?<!\d)(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?!\d)/g)) {
      const yRaw = Number(m[3]);
      const y = m[3].length === 2 ? 2000 + yRaw : yRaw;
      addCand(validIsoDate(y, Number(m[2]), Number(m[1])), false);
    }
    // 4. Kurzes deutsches Datum ohne Jahr (nur mit Referenzdatum): "28.11." oder "28.11 14:23"
    if (refYear) {
      const inferYear = (day, month) => {
        let iso = validIsoDate(refYear, month, day);
        if (iso && iso > ref) iso = validIsoDate(refYear - 1, month, day);
        else if (!iso && month === 2 && day === 29) iso = validIsoDate(refYear - 1, 2, 29);
        return iso;
      };
      for (const m of src.matchAll(/(?<!\d)(\d{1,2})\.(\d{1,2})\.(?:\s*(\d{1,2}[:.]\d{2}))?(?!\d)/g)) {
        addCand(inferYear(Number(m[1]), Number(m[2])), m[3]);
      }
      for (const m of src.matchAll(/(?<!\d)(\d{1,2})\.(\d{1,2})(?!\.\d)(?=\s+\d{1,2}[:.]\d{2}(?!\d))/g)) {
        addCand(inferYear(Number(m[1]), Number(m[2])), true);
      }
    }

    if (!cands.length) return null;
    cands.sort((a, b) => (Number(b.hasTime) - Number(a.hasTime)) || b.date.localeCompare(a.date));
    return cands[0].date;
  }

  function effectiveDocDate(doc, bankItem) {
    const postingDate = parseDate(doc?.posting_date);
    const info = extractCreditorAndPurpose(doc, bankItem);
    const counterText = (doc?.fin_document_items || [])
      .filter(i => i !== bankItem && (!bankItem?.id || i.id !== bankItem.id))
      .map(i => String(i.description || ''))
      .filter(Boolean)
      .join(' ');
    const purposeText = [info.descPurpose, counterText].filter(Boolean).join(' ');
    const fromPurpose = extractPurposeDate(purposeText, postingDate);
    if (fromPurpose) return fromPurpose;
    const docDate = parseDate(doc?.doc_date);
    if (docDate && postingDate && docDate < postingDate && dayDiff(docDate, postingDate) <= 45) {
      return docDate;
    }
    return postingDate || docDate || '';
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
        return { tx: { booking_date: d, amount, counterparty: o.name || 'Trade Republic', purpose: o.description || type, ref } };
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

  // ---------- Beleg-Suche & -Filter ----------
  function extractCreditorAndPurpose(doc, bankItem) {
    const desc = String(bankItem?.description || '');
    const sepIdx = desc.indexOf(' – ');
    const descParty = sepIdx > 0 ? desc.slice(0, sepIdx).trim() : '';
    const descPurpose = sepIdx > 0 ? desc.slice(sepIdx + 3).trim() : desc;
    const creditor = String(doc?.fin_merchants?.name || descParty || '').trim();
    const purposes = [descPurpose, ...(doc?.fin_document_items || []).map(i => String(i.description || ''))];
    if (doc?.notes) purposes.push(String(doc.notes));
    return { creditor, descParty, descPurpose, purposes: purposes.filter(Boolean) };
  }

  function parseAmountFilter(query) {
    const raw = String(query || '').trim();
    if (!raw) return null;
    const rangeM = raw.match(/^([+-]?\s*[\d.,]+)\s*(?:-|–|\.\.)\s*([+-]?\s*[\d.,]+)(?:\s*€)?$/);
    if (rangeM) {
      const a = parseNumber(rangeM[1]), b = parseNumber(rangeM[2]);
      if (Number.isFinite(a) && Number.isFinite(b)) {
        return { mode: 'range', min: Math.min(a, b), max: Math.max(a, b) };
      }
      return null;
    }
    const cmpM = raw.match(/^(>=|<=|>|<)\s*([+-]?\s*[\d.,]+)(?:\s*€)?$/);
    if (cmpM) {
      const v = parseNumber(cmpM[2]);
      return Number.isFinite(v) ? { mode: cmpM[1], value: v, signed: /[+-]/.test(cmpM[2]) } : null;
    }
    if (/^(>=|<=|>|<)$/.test(raw)) return null;
    const hasSign = /^[+-]/.test(raw);
    const v = parseNumber(raw);
    if (Number.isFinite(v)) return { mode: hasSign ? 'exactSigned' : 'exactAbs', value: v };
    return { mode: 'invalid' };
  }

  function matchesAmountFilter(doc, bankItem, parsed) {
    if (!parsed) return true;
    if (parsed.mode === 'invalid') return false;
    const bankAmt = Number(bankItem?.amount) || 0;
    const absBank = Math.abs(bankAmt);
    if (parsed.mode === 'exactSigned') return Math.abs(bankAmt - parsed.value) < 0.005;
    if (parsed.mode === 'exactAbs') {
      const target = Math.abs(parsed.value);
      if (Math.abs(absBank - target) < 0.005) return true;
      return (doc?.fin_document_items || []).some(i => Math.abs(Math.abs(Number(i.amount) || 0) - target) < 0.005);
    }
    if (parsed.mode === 'range') return absBank >= parsed.min - 0.005 && absBank <= parsed.max + 0.005;
    const cmpVal = parsed.signed ? bankAmt : absBank;
    if (parsed.mode === '>') return cmpVal > parsed.value + 1e-6;
    if (parsed.mode === '>=') return cmpVal >= parsed.value - 0.005;
    if (parsed.mode === '<') return cmpVal < parsed.value - 1e-6;
    if (parsed.mode === '<=') return cmpVal <= parsed.value + 0.005;
    return true;
  }

  function isValidIsoDate(val) {
    const s = String(val || '').trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return false;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
  }

  function expandAccountIds(rootId, accounts) {
    const rootStr = String(rootId || '').trim();
    if (!rootStr) return new Set();
    const res = new Set([rootStr]);
    let added = true;
    while (added) {
      added = false;
      for (const a of accounts || []) {
        const id = String(a?.id || '');
        const pid = a?.parent_id != null ? String(a.parent_id) : '';
        if (id && pid && res.has(pid) && !res.has(id)) {
          res.add(id);
          added = true;
        }
      }
    }
    return res;
  }

  /**
   * Erweitert eine Liste von Kontonummern anhand des Kontenrahmens (parent_id)
   * um ihre Unterkonten (nur für Read-/Filter-Abfragen, nie für Buchungen!).
   */
  function expandAccountIdList(ids, accounts, opts) {
    const includeChildren = !opts || opts.includeChildren !== false;
    const list = Array.isArray(ids) ? ids : (ids != null && String(ids).trim() ? [ids] : []);
    const out = new Set();
    const expanded = [];
    for (const raw of list) {
      const rootStr = String(raw || '').trim();
      if (!rootStr) continue;
      if (!includeChildren) {
        out.add(rootStr);
        continue;
      }
      const exp = expandAccountIds(rootStr, accounts);
      const children = [];
      for (const id of exp) {
        out.add(id);
        if (id !== rootStr) children.push(id);
      }
      if (children.length) {
        expanded.push({ root: rootStr, children });
      }
    }
    return { ids: [...out], expanded };
  }

  function normalizeAccountId(val) {
    return val == null ? '' : String(val).trim();
  }

  /**
   * Prüft robust, ob ein Beleg Konto 4990 (Klärung) berührt – unabhängig von
   * Soll/Haben-Vorzeichen, String/Number-Typ oder fehlenden contra_account-Feldern.
   */
  function isClearing4990Doc(doc, opts) {
    if (!doc) return false;
    const includeReversed = Boolean(opts && opts.includeReversed);
    if (!includeReversed && (String(doc.status || '').toLowerCase() === 'reversed' || doc.reversed_by_doc_id)) return false;
    const items = Array.isArray(doc.fin_document_items) ? doc.fin_document_items : [];
    if (items.some(i => i && (normalizeAccountId(i.account_id) === '4990' || normalizeAccountId(i.contra_account) === '4990'))) {
      return true;
    }
    return normalizeAccountId(doc.contra_account) === '4990' || normalizeAccountId(doc.clearing_account) === '4990';
  }

  // ---------- Belegarten & Belegnummern (BELNR) ----------
  const DOC_TYPE_KEYS = ['BK', 'RE', 'ST', 'MA', 'AB', 'UM', 'SV'];
  const DOC_TYPE_BASE_CLASSES = 'border rounded px-1.5 py-0.5 transition-colors';
  const DOC_TYPE_CONFIG = {
    BK: {
      key: 'BK',
      label: 'BK',
      title: 'Bank (DKB- & PayPal-Import)',
      classes: 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800'
    },
    RE: {
      key: 'RE',
      label: 'RE',
      title: 'Rechnungen & ember-Kassenbons',
      classes: 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
    },
    ST: {
      key: 'ST',
      label: 'ST',
      title: 'Storno / Umkehrbuchung',
      classes: 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800'
    },
    MA: {
      key: 'MA',
      label: 'MA',
      title: 'Manuelle Buchung / SA',
      classes: 'bg-slate-100 text-slate-700 border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
    },
    AB: {
      key: 'AB',
      label: 'AB',
      title: 'Abschreibung / Anlagen (fin_assets)',
      classes: 'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800'
    },
    UM: {
      key: 'UM',
      label: 'UM',
      title: 'Umbuchung / Verrechnung (1320)',
      classes: 'bg-violet-50 text-violet-700 border-violet-200 hover:bg-violet-100 dark:bg-violet-950/50 dark:text-violet-300 dark:border-violet-800'
    },
    SV: {
      key: 'SV',
      label: 'SV',
      title: 'Saldovortrag / Jahresabschluss',
      classes: 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800'
    },
    DEFAULT: {
      key: 'DEFAULT',
      label: '',
      title: 'Beleg',
      classes: 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
    }
  };

  function getDocNumber(doc) {
    if (!doc || typeof doc !== 'object') return '';
    const raw = doc.doc_number ?? doc.doc_no ?? doc.belnr ?? doc.document_number ?? '';
    const direct = String(raw || '').trim();
    if (direct) return direct;
    const key = String(doc.document_key || '').trim();
    if (key && !/^[0-9a-f]{40,}$/i.test(key) && !/^(?:ember|bank|csv|manual|raw):/i.test(key)) {
      if (/^(?:[A-Za-z]{2}[-_/])?\d+$/.test(key) || /^[A-Za-z]{2}[-_/]\d{4}[-_/]\d+$/.test(key)) {
        return key;
      }
    }
    return '';
  }

  function getDocBadgeParts(docNumber) {
    const raw = String(docNumber ?? '').trim();
    if (!raw) return { prefix: '', sep: '', number: '', raw: '' };
    const m = raw.match(/^([A-Za-z]{2})([-_/\s]?)(\d[\w-]*)$/);
    if (m) {
      return { prefix: m[1].toUpperCase(), sep: m[2] || '', number: m[3], raw };
    }
    const onlyPrefix = raw.match(/^([A-Za-z]{2})$/);
    if (onlyPrefix) {
      return { prefix: onlyPrefix[1].toUpperCase(), sep: '', number: '', raw };
    }
    return { prefix: '', sep: '', number: raw, raw };
  }

  function resolveDocType(docOrNumber, explicitType = '') {
    const checkKey = (k) => {
      const up = String(k || '').trim().toUpperCase();
      return Object.prototype.hasOwnProperty.call(DOC_TYPE_CONFIG, up) && up !== 'DEFAULT' ? up : '';
    };
    const fromExplicit = checkKey(explicitType);
    if (fromExplicit) return fromExplicit;

    if (typeof docOrNumber === 'string') {
      const parts = getDocBadgeParts(docOrNumber);
      const fromStr = checkKey(parts.prefix);
      return fromStr || 'DEFAULT';
    }

    const doc = docOrNumber;
    if (!doc || typeof doc !== 'object') return 'DEFAULT';
    const docNum = getDocNumber(doc);
    if (docNum) {
      const fromNum = checkKey(getDocBadgeParts(docNum).prefix);
      if (fromNum) return fromNum;
    }
    const fromField = checkKey(doc.doc_type || doc.document_type || doc.belegart);
    if (fromField) return fromField;

    const status = String(doc.status || '').toLowerCase();
    const source = String(doc.source || '').toLowerCase();
    if (source === 'year_end_closing' || String(doc.raw_hash || '').startsWith('sv:')) return 'SV';
    if (status === 'reversed' || doc.reversed_by_doc_id || doc.reversal_of_key || source === 'reversal') return 'ST';
    if (source === 'manual_clearing_diff' || source === 'transfer' || source === 'clearing') return 'UM';
    if (source === 'asset' || source === 'depreciation' || source === 'fin_assets' || source === 'afa') return 'AB';
    if (source === 'ember_receipt' || source === 'invoice' || doc.ember_receipt_id) return 'RE';
    if (source === 'manual' || source === 'sa') return 'MA';
    if (source === 'bank_import' || source === 'csv' || source === 'paypal' || source === 'dkb') return 'BK';

    const items = Array.isArray(doc.fin_document_items) ? doc.fin_document_items : [];
    if (items.some(i => String(i?.account_id || '') === '1320')) return 'UM';
    if (items.some(i => i?.equipment_id || /^48\d{2}$/.test(String(i?.account_id || '')))) return 'AB';
    return 'DEFAULT';
  }

  function getDocBadgeClasses(docNumber, docType = '') {
    const typeKey = resolveDocType(docNumber, docType);
    const cfg = DOC_TYPE_CONFIG[typeKey] || DOC_TYPE_CONFIG.DEFAULT;
    return `${DOC_TYPE_BASE_CLASSES} ${cfg.classes}`;
  }

  function normalizeDocQuery(rawQuery) {
    const q = String(rawQuery || '').trim();
    if (!q) return { raw: '', stripped: '', upper: '', lower: '', hasHash: false, isDigits: false, isTypePrefix: false, isDocLike: false };
    const hasHash = q.startsWith('#');
    const stripped = q.replace(/^#+/, '').trim();
    const upper = stripped.toUpperCase();
    const lower = stripped.toLowerCase();
    const isDigits = /^\d+$/.test(stripped);
    const isTypePrefix = DOC_TYPE_KEYS.includes(upper);
    const isDocLike = hasHash || isDigits || isTypePrefix || /^[A-Za-z]{2}[-_/]?\d+$/.test(stripped);
    return { raw: q, stripped, upper, lower, hasHash, isDigits, isTypePrefix, isDocLike };
  }

  function scoreDocNumberMatch(doc, rawQuery) {
    const nq = normalizeDocQuery(rawQuery);
    if (!nq.stripped) return 0;
    const docNum = getDocNumber(doc);
    if (!docNum) return 0;
    const numUpper = docNum.toUpperCase();
    const parts = getDocBadgeParts(docNum);
    const digitsOnly = String(parts.number || '').toUpperCase();
    const compactNum = numUpper.replace(/[-_/\s]/g, '');
    const compactQ = nq.upper.replace(/[-_/\s]/g, '');

    if (numUpper === nq.upper || compactNum === compactQ) return 100;
    if (nq.isDigits && digitsOnly === nq.upper) return 95;
    if (nq.isDigits && digitsOnly.replace(/^0+/, '') === nq.upper.replace(/^0+/, '') && nq.upper.replace(/^0+/, '') !== '') return 92;
    if (nq.isTypePrefix && (parts.prefix === nq.upper || resolveDocType(doc) === nq.upper)) return 85;
    if (numUpper.startsWith(nq.upper) || compactNum.startsWith(compactQ)) return 75;
    if (nq.isDigits && digitsOnly.startsWith(nq.upper)) return 70;
    if (numUpper.includes(nq.upper) || compactNum.includes(compactQ)) return 50;
    return 0;
  }

  function filterDocuments(docs, filters, findBankItem) {
    const f = filters || {};
    const credList = Array.isArray(f.creditor)
      ? f.creditor.map(s => String(s || '').trim().toLowerCase()).filter(Boolean)
      : (String(f.creditor || '').trim() ? [String(f.creditor).trim().toLowerCase()] : []);
    const credIsMulti = Array.isArray(f.creditor);
    const hasCredFilter = credList.length > 0;
    const purpQ = String(f.purpose || '').trim().toLowerCase();
    const textQ = String(f.textQuery || '').trim().toLowerCase();
    const nq = normalizeDocQuery(f.textQuery || '');
    const rawDocTypes = f.docTypes instanceof Set ? [...f.docTypes] : (Array.isArray(f.docTypes) ? f.docTypes : []);
    const docTypeSet = rawDocTypes.length
      ? new Set(rawDocTypes.map(t => String(t || '').trim().toUpperCase()).filter(t => DOC_TYPE_KEYS.includes(t)))
      : null;
    const hasDocTypeFilter = !!(docTypeSet && docTypeSet.size > 0);
    const amtParsed = parseAmountFilter(f.amount);
    const minAmt = (f.minAmount !== '' && f.minAmount != null && Number.isFinite(Number(f.minAmount))) ? Number(f.minAmount) : null;
    const maxAmt = (f.maxAmount !== '' && f.maxAmount != null && Number.isFinite(Number(f.maxAmount))) ? Number(f.maxAmount) : null;
    const yearList = Array.isArray(f.year) ? f.year.map(String).filter(Boolean)
      : (String(f.year || '').trim() ? [String(f.year).trim()] : []);
    const yearSet = yearList.length ? new Set(yearList) : null;
    const fromQ = parseDate(f.dateFrom) || String(f.dateFrom || '').trim();
    const toQ = parseDate(f.dateTo) || String(f.dateTo || '').trim();
    const accList = Array.isArray(f.account) ? f.account.map(String).filter(Boolean)
      : (String(f.account || '').trim() ? [String(f.account).trim()] : []);
    const accSet = accList.length
      ? (f.accountIds instanceof Set ? f.accountIds
        : Array.isArray(f.accountIds) ? new Set(f.accountIds.map(String))
        : new Set(accList))
      : null;
    const accExclude = Boolean(f.accountExclude);
    const accAnySide = Boolean(f.accountAnySide);
    const catList = Array.isArray(f.category) ? f.category.map(String).filter(Boolean)
      : (String(f.category || '').trim() ? [String(f.category).trim()] : []);
    const catSet = catList.length
      ? (f.categoryIds instanceof Set ? f.categoryIds
        : Array.isArray(f.categoryIds) ? new Set(f.categoryIds.map(String))
        : new Set(catList))
      : null;
    const catExclude = Boolean(f.categoryExclude);
    const catAnySide = Boolean(f.categoryAnySide);
    const clsList = Array.isArray(f.accountClass) ? f.accountClass.map(String).filter(Boolean)
      : (String(f.accountClass || '').trim() ? [String(f.accountClass).trim()] : []);
    const clsSet = clsList.length
      ? (f.accountClassIds instanceof Set ? f.accountClassIds
        : Array.isArray(f.accountClassIds) ? new Set(f.accountClassIds.map(String))
        : null)
      : null;
    const dcSide = f.dcSide === 'debit' || f.dcSide === 'credit' ? f.dcSide : '';
    if (!hasCredFilter && !purpQ && !textQ && !hasDocTypeFilter && !amtParsed && minAmt === null && maxAmt === null && !yearSet && !fromQ && !toQ && !accSet && !catSet && !clsSet && !dcSide) return docs;

    return docs.filter(doc => {
      if (hasDocTypeFilter) {
        const docNum = getDocNumber(doc);
        if (!docNum) return false;
        const resolved = resolveDocType(doc);
        if (!docTypeSet.has(resolved)) return false;
      }
      const bankItem = findBankItem ? findBankItem(doc) : ((doc.fin_document_items || [])[0] || {});
      const d = effectiveDocDate(doc, bankItem) || String(doc.posting_date || '').slice(0, 10);
      if (yearSet && !yearSet.has(d.slice(0, 4))) return false;
      if (fromQ && (!d || d < fromQ)) return false;
      if (toQ && (!d || d > toQ)) return false;
      if (accSet) {
        const matchesBank = accSet.has(String(bankItem?.account_id || ''));
        const matchesCounter = accAnySide && (doc.fin_document_items || []).some(i =>
          i !== bankItem && (!bankItem?.id || i.id !== bankItem.id) && accSet.has(String(i.account_id || ''))
        );
        const matchesAcc = matchesBank || matchesCounter;
        if (accExclude ? matchesAcc : !matchesAcc) return false;
      }
      if (catSet) {
        const matchesCounter = (doc.fin_document_items || []).some(i =>
          i !== bankItem && (!bankItem?.id || i.id !== bankItem.id) && catSet.has(String(i.account_id || ''))
        );
        const matchesBank = catAnySide && catSet.has(String(bankItem?.account_id || ''));
        const hasCat = matchesCounter || matchesBank;
        if (catExclude ? hasCat : !hasCat) return false;
      }
      if (clsSet) {
        const hasCls = (doc.fin_document_items || []).some(i =>
          i !== bankItem && (!bankItem?.id || i.id !== bankItem.id) && clsSet.has(String(i.account_id || ''))
        );
        if (!hasCls) return false;
      }
      if (dcSide) {
        const checkSide = (v) => dcSide === 'debit' ? v > 0.005 : v < -0.005;
        let sideMatched = false;
        if (catSet && catAnySide && !catExclude) {
          if (catSet.has(String(bankItem?.account_id || '')) && checkSide(Number(bankItem?.amount) || 0)) sideMatched = true;
          if (!sideMatched) {
            sideMatched = (doc.fin_document_items || []).some(i =>
              i !== bankItem && (!bankItem?.id || i.id !== bankItem.id) && catSet.has(String(i.account_id || '')) && checkSide(Number(i.amount) || 0)
            );
          }
        } else {
          sideMatched = checkSide(Number(bankItem?.amount) || 0);
        }
        if (!sideMatched) return false;
      }
      if (amtParsed && !matchesAmountFilter(doc, bankItem, amtParsed)) return false;
      if (minAmt !== null || maxAmt !== null) {
        const absBank = Math.abs(Number(bankItem?.amount) || 0);
        if (minAmt !== null && absBank < minAmt - 0.005) return false;
        if (maxAmt !== null && absBank > maxAmt + 0.005) return false;
      }
      if (hasCredFilter || purpQ || textQ) {
        const info = extractCreditorAndPurpose(doc, bankItem);
        if (hasCredFilter) {
          const credLow = info.creditor.toLowerCase();
          const partyLow = info.descParty.toLowerCase();
          const matched = credIsMulti
            ? credList.some(q => credLow === q || partyLow === q)
            : credList.some(q => credLow.includes(q) || partyLow.includes(q));
          if (!matched) return false;
        }
        if (purpQ && !info.purposes.some(p => p.toLowerCase().includes(purpQ))) return false;
        if (textQ) {
          const docScore = scoreDocNumberMatch(doc, nq.raw);
          if (docScore > 0) return true;
          if (nq.hasHash) return false;
          const docNum = getDocNumber(doc);
          const hay = [docNum, info.creditor, info.descParty, ...info.purposes].join(' ').toLowerCase();
          if (!hay.includes(nq.lower || textQ)) return false;
        }
      }
      return true;
    });
  }

  function filterDocumentsByCostObjects(docs, filters, costObjects, isPaymentAccount) {
    const f = filters || {};
    const toSet = (v) => {
      const arr = Array.isArray(v) ? v.map(String).filter(Boolean)
        : (String(v || '').trim() ? [String(v).trim()] : []);
      return arr.length ? new Set(arr) : null;
    };
    const ccSet = toSet(f.costCenter);
    const ioSet = toSet(f.internalOrder);
    const pcSet = toSet(f.profitCenter);
    if (!ccSet && !ioSet && !pcSet) return docs;

    const coById = new Map((costObjects || []).map(c => [String(c.id), c]));
    const isPay = isPaymentAccount || (() => false);

    return docs.filter(doc => (doc.fin_document_items || []).some(i => {
      const coId = i.cost_object_id ? String(i.cost_object_id) : '';
      const co = coId ? coById.get(coId) : null;
      const isCounter = String(i.account_id || '') !== '4990' && !isPay(i.account_id);

      if (ccSet) {
        const matchNone = ccSet.has('none') && isCounter && (!co || co.type === 'PROFIT_CENTER');
        const matchDirect = Boolean(coId) && ccSet.has(coId);
        const matchParent = co?.type === 'INTERNAL_ORDER' && Boolean(co.parent_cost_object_id) && ccSet.has(String(co.parent_cost_object_id));
        if (!matchNone && !matchDirect && !matchParent) return false;
      }

      if (ioSet) {
        const matchNone = ioSet.has('none') && isCounter && co?.type !== 'INTERNAL_ORDER';
        const matchDirect = Boolean(coId) && ioSet.has(coId);
        if (!matchNone && !matchDirect) return false;
      }

      if (pcSet) {
        const matchNone = pcSet.has('none') && isCounter && co?.type !== 'PROFIT_CENTER';
        const matchDirect = Boolean(coId) && pcSet.has(coId);
        if (!matchNone && !matchDirect) return false;
      }

      return true;
    }));
  }

  // ---------- Dublettenprüfung ----------
  function scoreDocForKeep(doc) {
    const items = doc?.fin_document_items || [];
    const has4990 = items.some(i => String(i.account_id) === '4990');
    let score = 0;
    if (doc?.status !== 'open' && !has4990) score += 100;
    if (items.some(i => i.cost_object_id)) score += 30;
    if (items.length > 2) score += 20;
    if (doc?.raw_hash) score += 5;
    return score;
  }

  function duplicateTextKey(doc, bankItem) {
    const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const info = extractCreditorAndPurpose(doc, bankItem);
    const creditor = norm(info.creditor);
    const counterPurposes = (doc?.fin_document_items || [])
      .filter(i => i !== bankItem && (!bankItem?.id || i.id !== bankItem.id))
      .map(i => norm(i.description))
      .filter(Boolean);
    const bankPurpose = info.descPurpose && norm(info.descPurpose) !== 'split-buchung bankseite'
      ? norm(info.descPurpose)
      : '';
    const purpose = counterPurposes.join(' | ') || bankPurpose;
    return { creditor, purpose };
  }

  function sameDuplicateText(a, b) {
    if (a.creditor || b.creditor) {
      return Boolean(a.creditor && b.creditor && a.creditor === b.creditor);
    }
    if (a.purpose || b.purpose) {
      return Boolean(a.purpose && b.purpose && a.purpose === b.purpose);
    }
    return true;
  }

  function findDuplicateGroups(docs, findBankItem, options = {}) {
    const maxDays = Number.isFinite(options.maxDays) ? options.maxDays : 2;
    const amountTol = Number.isFinite(options.amountTol) ? options.amountTol : 0.01;
    const entries = [];
    const seenDocIds = new Set();
    for (const doc of docs || []) {
      if (!doc || doc.status === 'reversed') continue;
      if (doc.id != null) {
        const key = String(doc.id);
        if (seenDocIds.has(key)) continue;
        seenDocIds.add(key);
      }
      const date = parseDate(doc.posting_date);
      if (!date) continue;
      const bank = findBankItem ? findBankItem(doc) : ((doc.fin_document_items || [])[0] || null);
      const account_id = String(bank?.account_id || '');
      const amount = Number(bank?.amount);
      if (!account_id || !Number.isFinite(amount) || Math.abs(amount) < 0.005) continue;
      entries.push({ doc, date, account_id, amount, textKey: duplicateTextKey(doc, bank) });
    }

    const byAcc = new Map();
    for (const e of entries) {
      if (!byAcc.has(e.account_id)) byAcc.set(e.account_id, []);
      byAcc.get(e.account_id).push(e);
    }

    const groups = [];
    for (const [account_id, list] of byAcc) {
      list.sort((a, b) => a.date.localeCompare(b.date) || String(a.doc.id).localeCompare(String(b.doc.id)));
      const visited = new Uint8Array(list.length);
      for (let i = 0; i < list.length; i++) {
        if (visited[i]) continue;
        visited[i] = 1;
        const comp = [list[i]];
        const queue = [i];
        while (queue.length) {
          const curIdx = queue.shift();
          const cur = list[curIdx];
          for (let j = 0; j < list.length; j++) {
            if (visited[j]) continue;
            const cand = list[j];
            if (
              Math.abs(cand.amount - cur.amount) <= amountTol + 1e-9
              && dayDiff(cand.date, cur.date) <= maxDays
              && sameDuplicateText(cur.textKey, cand.textKey)
            ) {
              visited[j] = 1;
              comp.push(cand);
              queue.push(j);
            }
          }
        }
        if (comp.length < 2) continue;
        comp.sort((a, b) => a.date.localeCompare(b.date) || String(a.doc.id).localeCompare(String(b.doc.id)));
        let keep = comp[0];
        let bestScore = scoreDocForKeep(keep.doc);
        for (let k = 1; k < comp.length; k++) {
          const s = scoreDocForKeep(comp[k].doc);
          if (s > bestScore) {
            bestScore = s;
            keep = comp[k];
          }
        }
        groups.push({
          account_id,
          amount: keep.amount,
          minDate: comp[0].date,
          maxDate: comp[comp.length - 1].date,
          docs: comp.map(x => x.doc),
          keepId: keep.doc.id,
          reverseIds: comp.filter(x => x.doc.id !== keep.doc.id).map(x => x.doc.id)
        });
      }
    }

    groups.sort((a, b) => b.maxDate.localeCompare(a.maxDate) || a.account_id.localeCompare(b.account_id));
    return groups;
  }

  function hasTextOverlap(a, b) {
    const words = s => String(s || '').toLowerCase().split(/[^a-z0-9äöüß]+/).filter(w => w.length >= 4);
    const wordsA = words(a);
    const wordsB = words(b);
    if (!wordsA.length || !wordsB.length) return null;
    const aLow = String(a || '').toLowerCase();
    const bLow = String(b || '').toLowerCase();
    return wordsA.some(w => bLow.includes(w)) || wordsB.some(w => aLow.includes(w));
  }

  function findImportDuplicates(candidates, existingDocs, options = {}) {
    const maxDays = Number.isFinite(options.maxDays) ? options.maxDays : 2;
    const amountTol = Number.isFinite(options.amountTol) ? options.amountTol : 0.01;
    const bankAccountId = options.bankAccountId ? String(options.bankAccountId) : null;

    const pool = (existingDocs || []).filter(d => {
      if (!d || d.status === 'reversed') return false;
      if (bankAccountId && String(d.account_id || '') !== bankAccountId) return false;
      return Boolean(parseDate(d.posting_date)) && Number.isFinite(Number(d.amount));
    });

    const usedDocIds = new Set();
    const matches = [];
    for (const c of candidates || []) {
      const tx = c.tx || c;
      const txDate = parseDate(tx.postingDate || tx.posting_date);
      const txAmt = Number(tx.amount);
      if (!txDate || !Number.isFinite(txAmt) || Math.abs(txAmt) < 0.005) continue;
      const txText = `${tx.counterparty || ''} ${tx.purpose || ''}`;

      let best = null;
      let bestScore = -1;
      let bestDiff = 0;
      for (const d of pool) {
        if (usedDocIds.has(d.id)) continue;
        if (Math.abs(Number(d.amount) - txAmt) > amountTol + 1e-9) continue;
        const diff = dayDiff(parseDate(d.posting_date), txDate);
        if (diff > maxDays) continue;
        const docText = `${d.counterparty || ''} ${d.description || ''}`;
        const overlap = hasTextOverlap(txText, docText);
        if (overlap === false) continue;
        const score = (maxDays - diff) * 10 + (overlap ? 5 : 0);
        if (score > bestScore) {
          bestScore = score;
          best = d;
          bestDiff = diff;
        }
      }
      if (best) {
        usedDocIds.add(best.id);
        matches.push({ idx: c.idx, tx, matchedDoc: best, dayDiff: bestDiff });
      }
    }
    return matches;
  }

  // ---------- Mehrstufige Journal-Gruppierung ----------
  const GROUP_DEFS = [
    { key: 'date', label: 'Datum', type: 'date' },
    { key: 'month', label: 'Monat', type: 'date' },
    { key: 'year', label: 'Jahr', type: 'date' },
    { key: 'account', label: 'Konto', type: 'text' },
    { key: 'creditor', label: 'Geschäftspartner', type: 'text' },
    { key: 'purpose', label: 'Verwendungszweck', type: 'text' },
    { key: 'category', label: 'Gegenkonto', type: 'text' },
    { key: 'costCenter', label: 'Kostenstelle', type: 'text', co: true },
    { key: 'internalOrder', label: 'Innenauftrag', type: 'text', co: true },
    { key: 'profitCenter', label: 'Profit Center', type: 'text', co: true },
    { key: 'amount', label: 'Betrag', type: 'number' },
    { key: 'side', label: 'Soll / Haben', type: 'side' },
    { key: 'status', label: 'Status', type: 'text' }
  ];

  const GROUP_DEF_MAP = new Map(GROUP_DEFS.map(d => [d.key, d]));

  function formatGroupAmount(amount) {
    const rounded = Math.round((Number(amount) || 0) * 100) / 100 || 0;
    const sign = rounded >= 0 ? '+' : '-';
    return `${sign}${Math.abs(rounded).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
  }

  function extractGroupKey(doc, colKey, ctx) {
    const bankItem = ctx.findBankItem ? ctx.findBankItem(doc) : ((doc.fin_document_items || [])[0] || {});
    const items = doc.fin_document_items || [];
    const counterItems = items.filter(i => i !== bankItem && (!bankItem?.id || i.id !== bankItem.id));
    const dateStr = String(
      (ctx.getDisplayDate ? ctx.getDisplayDate(doc, bankItem) : effectiveDocDate(doc, bankItem)) || doc.posting_date || ''
    ).slice(0, 10);

    switch (colKey) {
      case 'date':
        return dateStr
          ? { key: dateStr, label: dateStr, sortValue: dateStr, empty: false }
          : { key: '__empty__', label: '(Ohne Datum)', sortValue: '', empty: true };

      case 'month': {
        const m = dateStr.slice(0, 7);
        return /^\d{4}-(0[1-9]|1[0-2])$/.test(m)
          ? { key: m, label: m, sortValue: m, empty: false }
          : { key: '__empty__', label: 'Ohne Datum', sortValue: '', empty: true };
      }

      case 'year': {
        const y = dateStr.slice(0, 4);
        return /^\d{4}$/.test(y)
          ? { key: y, label: y, sortValue: y, empty: false }
          : { key: '__empty__', label: '(Ohne Jahr)', sortValue: '', empty: true };
      }

      case 'account': {
        const accId = String(bankItem?.account_id || '').trim();
        if (!accId) return { key: '__empty__', label: '(Ohne Konto)', sortValue: '', empty: true };
        const label = ctx.getAccountName ? ctx.getAccountName(accId) : accId;
        return { key: accId, label, sortValue: label, empty: false };
      }

      case 'creditor': {
        const { creditor } = extractCreditorAndPurpose(doc, bankItem);
        return creditor
          ? { key: creditor.toLowerCase(), label: creditor, sortValue: creditor, empty: false }
          : { key: '__empty__', label: 'Geschäftspartner unbekannt', sortValue: '', empty: true };
      }

      case 'purpose': {
        const { descPurpose } = extractCreditorAndPurpose(doc, bankItem);
        return descPurpose
          ? { key: descPurpose, label: descPurpose, sortValue: descPurpose, empty: false }
          : { key: '__empty__', label: '(Ohne Verwendungszweck)', sortValue: '', empty: true };
      }

      case 'category': {
        const accIds = [];
        const seen = new Set();
        for (const ci of counterItems) {
          const id = String(ci.account_id || '').trim();
          if (id && !seen.has(id)) { seen.add(id); accIds.push(id); }
        }
        accIds.sort((a, b) => a.localeCompare(b, 'de'));
        if (!accIds.length) return { key: '__empty__', label: '(Ohne Gegenkonto)', sortValue: '', empty: true };
        const label = accIds.map(id => (ctx.getAccountName ? ctx.getAccountName(id) : id)).join(', ');
        return { key: accIds.join(','), label, sortValue: label, empty: false };
      }

      case 'costCenter':
      case 'internalOrder':
      case 'profitCenter': {
        const isPay = ctx.isPaymentAccount || (() => false);
        const coById = ctx.coById || new Map((ctx.costObjects || []).map(c => [String(c.id), c]));
        const matchedIds = new Set();
        for (const i of items) {
          if (String(i.account_id || '') === '4990' || isPay(i.account_id)) continue;
          const coId = i.cost_object_id ? String(i.cost_object_id) : '';
          const co = coId ? coById.get(coId) : null;
          if (!co) continue;
          if (colKey === 'costCenter') {
            if (co.type === 'COST_CENTER') matchedIds.add(String(co.id));
            else if (co.type === 'INTERNAL_ORDER' && co.parent_cost_object_id) matchedIds.add(String(co.parent_cost_object_id));
          } else if (colKey === 'internalOrder' && co.type === 'INTERNAL_ORDER') {
            matchedIds.add(String(co.id));
          } else if (colKey === 'profitCenter' && co.type === 'PROFIT_CENTER') {
            matchedIds.add(String(co.id));
          }
        }
        const emptyLabels = {
          costCenter: '(Ohne Kostenstelle)',
          internalOrder: '(Ohne Innenauftrag)',
          profitCenter: '(Ohne Profit Center)'
        };
        if (!matchedIds.size) return { key: '__empty__', label: emptyLabels[colKey], sortValue: '', empty: true };
        const formatCo = (id) => {
          if (ctx.costObjectLabel) return ctx.costObjectLabel(id);
          const c = coById.get(id);
          if (!c) return id;
          return c.code ? `${c.code} · ${c.name}` : c.name;
        };
        const entries = [...matchedIds]
          .map(id => ({ id, label: formatCo(id) }))
          .sort((a, b) => a.label.localeCompare(b.label, 'de', { sensitivity: 'base' }));
        const label = entries.map(e => e.label).join(', ');
        return { key: entries.map(e => e.id).join(','), label, sortValue: label, empty: false };
      }

      case 'amount': {
        const rawAmt = Number(bankItem?.amount) || 0;
        const rounded = Math.round(rawAmt * 100) / 100;
        const label = formatGroupAmount(rounded);
        return { key: rounded.toFixed(2), label, sortValue: rounded, empty: false };
      }

      case 'side': {
        const amt = Number(bankItem?.amount) || 0;
        return amt >= 0
          ? { key: 'debit', label: 'Soll', sortValue: '0', empty: false }
          : { key: 'credit', label: 'Haben', sortValue: '1', empty: false };
      }

      case 'status': {
        if (doc.status === 'reversed') return { key: 'reversed', label: 'Storniert', sortValue: '2', empty: false };
        const isOpen = items.some(i => String(i.account_id || '') === '4990');
        return isOpen
          ? { key: 'open', label: 'Klärung 4990', sortValue: '1', empty: false }
          : { key: 'cleared', label: 'Aktiv', sortValue: '0', empty: false };
      }

      default:
        return { key: '__empty__', label: '(Unbekannt)', sortValue: '', empty: true };
    }
  }

  function buildDocumentGroups(docs, groupBy, ctx = {}) {
    const keys = (groupBy || []).filter(k => GROUP_DEF_MAP.has(k));
    if (!keys.length) return null;
    const enrichedCtx = {
      ...ctx,
      coById: ctx.coById || new Map((ctx.costObjects || []).map(c => [String(c.id), c]))
    };

    const buildLevel = (list, level, parentPath) => {
      const colKey = keys[level];
      const def = GROUP_DEF_MAP.get(colKey);
      const buckets = new Map();

      for (const doc of list) {
        const entry = extractGroupKey(doc, colKey, enrichedCtx);
        let bucket = buckets.get(entry.key);
        if (!bucket) {
          bucket = {
            key: entry.key,
            label: entry.label,
            sortValue: entry.sortValue,
            empty: entry.empty,
            colKey,
            colLabel: def.label,
            level,
            path: parentPath ? `${parentPath}\x00${entry.key}` : entry.key,
            docs: [],
            sum: 0,
            inflow: 0,
            outflow: 0,
            activeCount: 0
          };
          buckets.set(entry.key, bucket);
        }
        bucket.docs.push(doc);
        if (doc.status !== 'reversed') {
          const bankItem = enrichedCtx.findBankItem ? enrichedCtx.findBankItem(doc) : ((doc.fin_document_items || [])[0] || {});
          const amt = Number(bankItem?.amount) || 0;
          bucket.sum += amt;
          if (amt > 0) bucket.inflow += amt;
          else if (amt < 0) bucket.outflow += amt;
          bucket.activeCount += 1;
        }
      }

      const arr = [...buckets.values()];
      arr.sort((a, b) => {
        if (a.empty !== b.empty) return a.empty ? 1 : -1;
        if (def.type === 'date') return String(b.sortValue).localeCompare(String(a.sortValue));
        if (def.type === 'number') return b.sortValue - a.sortValue;
        if (def.type === 'side') return String(a.sortValue).localeCompare(String(b.sortValue));
        return String(a.label).localeCompare(String(b.label), 'de', { sensitivity: 'base' });
      });

      const hasNext = level + 1 < keys.length;
      for (const node of arr) {
        node.sum = Math.round(node.sum * 100) / 100 || 0;
        node.inflow = Math.round(node.inflow * 100) / 100 || 0;
        node.outflow = Math.round(node.outflow * 100) / 100 || 0;
        node.count = node.docs.length;
        node.children = hasNext ? buildLevel(node.docs, level + 1, node.path) : null;
      }
      return arr;
    };

    return buildLevel(docs || [], 0, '');
  }

  function summarizeDocuments(docs, findBankItem) {
    let count = 0;
    let activeCount = 0;
    let inflow = 0;
    let outflow = 0;
    let sum = 0;
    for (const doc of docs || []) {
      count += 1;
      if (doc?.status === 'reversed') continue;
      activeCount += 1;
      const bankItem = findBankItem ? findBankItem(doc) : ((doc?.fin_document_items || [])[0] || {});
      const amt = Number(bankItem?.amount) || 0;
      sum += amt;
      if (amt > 0) inflow += amt;
      else if (amt < 0) outflow += amt;
    }
    return {
      count,
      activeCount,
      inflow: Math.round(inflow * 100) / 100 || 0,
      outflow: Math.round(outflow * 100) / 100 || 0,
      sum: Math.round(sum * 100) / 100 || 0
    };
  }

  // ---------- Line-Item-Sicht (Einzelposten-Modus) ----------
  function hasPositionLevelFilter(filters) {
    const f = filters || {};
    const nonEmpty = (v) => Array.isArray(v) ? v.some(Boolean) : Boolean(String(v || '').trim());
    return nonEmpty(f.category) || nonEmpty(f.costCenter) || nonEmpty(f.internalOrder) || nonEmpty(f.profitCenter);
  }

  function itemMatchesLineFilters(item, filters, ctx) {
    const f = filters || {};
    const toSet = (v) => {
      const arr = Array.isArray(v) ? v.map(String).filter(Boolean)
        : (String(v || '').trim() ? [String(v).trim()] : []);
      return arr.length ? new Set(arr) : null;
    };

    const accId = String(item?.account_id || '');
    const bankAccId = String(ctx?.bankItem?.account_id || '');
    const accList = Array.isArray(f.account) ? f.account.map(String).filter(Boolean)
      : (String(f.account || '').trim() ? [String(f.account).trim()] : []);
    if (accList.length && f.accountAnySide) {
      const accSet = f.accountIds instanceof Set ? f.accountIds
        : Array.isArray(f.accountIds) ? new Set(f.accountIds.map(String))
        : new Set(accList);
      const matchesAcc = accSet.has(accId) || accSet.has(bankAccId);
      if (f.accountExclude ? matchesAcc : !matchesAcc) return false;
    }
    const catAnySide = Boolean(f.categoryAnySide);
    const catList = Array.isArray(f.category) ? f.category.map(String).filter(Boolean)
      : (String(f.category || '').trim() ? [String(f.category).trim()] : []);
    if (catList.length) {
      const catSet = f.categoryIds instanceof Set ? f.categoryIds
        : Array.isArray(f.categoryIds) ? new Set(f.categoryIds.map(String))
        : new Set(catList);
      const matchesCat = catSet.has(accId) || (catAnySide && catSet.has(bankAccId));
      if (f.categoryExclude ? matchesCat : !matchesCat) return false;
    }

    const clsList = Array.isArray(f.accountClass) ? f.accountClass.map(String).filter(Boolean)
      : (String(f.accountClass || '').trim() ? [String(f.accountClass).trim()] : []);
    if (clsList.length) {
      const clsSet = f.accountClassIds instanceof Set ? f.accountClassIds
        : Array.isArray(f.accountClassIds) ? new Set(f.accountClassIds.map(String))
        : null;
      if (clsSet && !clsSet.has(accId)) return false;
    }

    const ccSet = toSet(f.costCenter);
    const ioSet = toSet(f.internalOrder);
    const pcSet = toSet(f.profitCenter);
    if (ccSet || ioSet || pcSet) {
      const coById = ctx.coById || new Map((ctx.costObjects || []).map(c => [String(c.id), c]));
      const isPay = ctx.isPaymentAccount || (() => false);
      const coId = item?.cost_object_id ? String(item.cost_object_id) : '';
      const co = coId ? coById.get(coId) : null;
      const isCounter = accId !== '4990' && !isPay(accId);

      if (ccSet) {
        const matchNone = ccSet.has('none') && isCounter && (!co || co.type === 'PROFIT_CENTER');
        const matchDirect = Boolean(coId) && ccSet.has(coId);
        const matchParent = co?.type === 'INTERNAL_ORDER' && Boolean(co.parent_cost_object_id) && ccSet.has(String(co.parent_cost_object_id));
        if (!matchNone && !matchDirect && !matchParent) return false;
      }
      if (ioSet) {
        const matchNone = ioSet.has('none') && isCounter && co?.type !== 'INTERNAL_ORDER';
        const matchDirect = Boolean(coId) && ioSet.has(coId);
        if (!matchNone && !matchDirect) return false;
      }
      if (pcSet) {
        const matchNone = pcSet.has('none') && isCounter && co?.type !== 'PROFIT_CENTER';
        const matchDirect = Boolean(coId) && pcSet.has(coId);
        if (!matchNone && !matchDirect) return false;
      }
    }
    return true;
  }

  function expandDocumentLines(docs, filters, ctx = {}) {
    const f = filters || {};
    const findBank = ctx.findBankItem || ((d) => ((d?.fin_document_items || [])[0] || {}));
    const coById = ctx.coById || new Map((ctx.costObjects || []).map(c => [String(c.id), c]));
    const enrichedCtx = { ...ctx, coById };
    const catList = Array.isArray(f.category) ? f.category.map(String).filter(Boolean)
      : (String(f.category || '').trim() ? [String(f.category).trim()] : []);
    const accList = Array.isArray(f.account) ? f.account.map(String).filter(Boolean)
      : (String(f.account || '').trim() ? [String(f.account).trim()] : []);
    const normIds = new Set();
    if (Boolean(f.categoryAnySide) && !f.categoryExclude && catList.length > 0) {
      const s = f.categoryIds instanceof Set ? f.categoryIds
        : Array.isArray(f.categoryIds) ? new Set(f.categoryIds.map(String))
        : new Set(catList);
      for (const id of s) normIds.add(id);
    }
    if (Boolean(f.accountAnySide) && !f.accountExclude && accList.length > 0) {
      const s = f.accountIds instanceof Set ? f.accountIds
        : Array.isArray(f.accountIds) ? new Set(f.accountIds.map(String))
        : new Set(accList);
      for (const id of s) normIds.add(id);
    }
    const catSet = normIds.size ? normIds : null;
    const lines = [];

    for (const doc of docs || []) {
      const bankItem = findBank(doc);
      const items = Array.isArray(doc?.fin_document_items) ? doc.fin_document_items : [];
      const counterItems = items.filter(i => i !== bankItem && (!bankItem?.id || i.id !== bankItem.id));
      const totalDocAmount = Math.round((Number(bankItem?.amount) || 0) * 100) / 100 || 0;
      const sourceItems = counterItems.length ? counterItems : (bankItem ? [bankItem] : []);
      const isSplit = counterItems.length > 1;
      const lineCtx = { ...enrichedCtx, bankItem };

      for (let idx = 0; idx < sourceItems.length; idx++) {
        const item = sourceItems[idx];
        if (!itemMatchesLineFilters(item, f, lineCtx)) continue;
        // Soll = positiv, Haben = negativ -> aus Bank-/Cashflow-Sicht Gegenposten negieren
        const rawLineAmt = counterItems.length ? -(Number(item?.amount) || 0) : (Number(item?.amount) || 0);
        let lineAmount = Math.round(rawLineAmt * 100) / 100 || 0;
        let signNormalized = false;
        let matchedSide = null;
        if (catSet) {
          const bankMatches = catSet.has(String(bankItem?.account_id || ''));
          const counterMatches = catSet.has(String(item?.account_id || ''));
          if (bankMatches) {
            // Gefiltertes Konto steht in Konto (bankItem): Betrag bleibt unverändert (+betrag)
            matchedSide = 'account';
          } else if (counterMatches) {
            // Gefiltertes Konto steht in Gegenkonto (item): Betrag wird invertiert (-betrag)
            lineAmount = Math.round((-lineAmount) * 100) / 100 || 0;
            signNormalized = true;
            matchedSide = 'counter';
          }
        }
        if (f.dcSide === 'debit' && lineAmount <= 0.005) continue;
        if (f.dcSide === 'credit' && lineAmount >= -0.005) continue;
        const itemKey = item?.id != null && item.id !== '' ? String(item.id) : `${item?.line_no ?? idx}`;
        lines.push({
          doc,
          bankItem,
          item,
          lineAmount,
          signNormalized,
          matchedSide,
          totalDocAmount,
          counterCount: counterItems.length,
          isSplit,
          lineKey: `${doc?.id ?? ''}:${itemKey}`
        });
      }
    }
    return lines;
  }

  function summarizeLines(lines) {
    let count = 0;
    let activeCount = 0;
    let inflow = 0;
    let outflow = 0;
    let sum = 0;
    const docIds = new Set();
    const activeDocIds = new Set();
    for (const line of lines || []) {
      count += 1;
      const doc = line?.doc;
      const docId = doc?.id != null ? String(doc.id) : null;
      if (docId) docIds.add(docId);
      const isReversed = String(doc?.status || '').toLowerCase() === 'reversed' || Boolean(doc?.reversed_by_doc_id) || Boolean(doc?.is_reversed);
      if (isReversed) continue;
      activeCount += 1;
      if (docId) activeDocIds.add(docId);
      const amt = Number(line?.lineAmount) || 0;
      sum += amt;
      if (amt > 0) inflow += amt;
      else if (amt < 0) outflow += amt;
    }
    return {
      count,
      activeCount,
      docCount: docIds.size,
      activeDocCount: activeDocIds.size,
      inflow: Math.round(inflow * 100) / 100 || 0,
      outflow: Math.round(outflow * 100) / 100 || 0,
      sum: Math.round(sum * 100) / 100 || 0
    };
  }

  function extractLineGroupKey(line, colKey, ctx) {
    const item = line?.item || {};
    const doc = line?.doc || {};
    if (colKey === 'category') {
      const accId = String(item.account_id || '').trim();
      if (!accId) return { key: '__empty__', label: '(Ohne Gegenkonto)', sortValue: '', empty: true };
      const label = ctx.getAccountName ? ctx.getAccountName(accId) : accId;
      return { key: accId, label, sortValue: label, empty: false };
    }
    if (colKey === 'costCenter' || colKey === 'internalOrder' || colKey === 'profitCenter') {
      const coById = ctx.coById || new Map((ctx.costObjects || []).map(c => [String(c.id), c]));
      const coId = item.cost_object_id ? String(item.cost_object_id) : '';
      const co = coId ? coById.get(coId) : null;
      const emptyLabels = {
        costCenter: '(Ohne Kostenstelle)',
        internalOrder: '(Ohne Innenauftrag)',
        profitCenter: '(Ohne Profit Center)'
      };
      let targetId = '';
      if (co) {
        if (colKey === 'costCenter') {
          if (co.type === 'COST_CENTER') targetId = String(co.id);
          else if (co.type === 'INTERNAL_ORDER' && co.parent_cost_object_id) targetId = String(co.parent_cost_object_id);
        } else if (colKey === 'internalOrder' && co.type === 'INTERNAL_ORDER') {
          targetId = String(co.id);
        } else if (colKey === 'profitCenter' && co.type === 'PROFIT_CENTER') {
          targetId = String(co.id);
        }
      }
      if (!targetId) return { key: '__empty__', label: emptyLabels[colKey], sortValue: '', empty: true };
      const c = coById.get(targetId);
      const label = ctx.costObjectLabel ? ctx.costObjectLabel(targetId) : (c?.code ? `${c.code} · ${c.name}` : (c?.name || targetId));
      return { key: targetId, label, sortValue: label, empty: false };
    }
    if (colKey === 'side') {
      const amt = Number(line?.lineAmount) || 0;
      return amt >= 0
        ? { key: 'debit', label: 'Soll', sortValue: '0', empty: false }
        : { key: 'credit', label: 'Haben', sortValue: '1', empty: false };
    }
    if (colKey === 'amount') {
      const rounded = Math.round((Number(line?.lineAmount) || 0) * 100) / 100 || 0;
      return { key: rounded.toFixed(2), label: formatGroupAmount(rounded), sortValue: rounded, empty: false };
    }
    return extractGroupKey(doc, colKey, ctx);
  }

  function buildLineGroups(lines, groupBy, ctx = {}) {
    const keys = (groupBy || []).filter(k => GROUP_DEF_MAP.has(k));
    if (!keys.length) return null;
    const enrichedCtx = {
      ...ctx,
      coById: ctx.coById || new Map((ctx.costObjects || []).map(c => [String(c.id), c]))
    };

    const buildLevel = (list, level, parentPath) => {
      const colKey = keys[level];
      const def = GROUP_DEF_MAP.get(colKey);
      const buckets = new Map();

      for (const line of list) {
        const entry = extractLineGroupKey(line, colKey, enrichedCtx);
        let bucket = buckets.get(entry.key);
        if (!bucket) {
          bucket = {
            key: entry.key,
            label: entry.label,
            sortValue: entry.sortValue,
            empty: entry.empty,
            colKey,
            colLabel: def.label,
            level,
            path: parentPath ? `${parentPath}\x00${entry.key}` : entry.key,
            lines: [],
            docs: [],
            _docIds: new Set(),
            sum: 0,
            inflow: 0,
            outflow: 0,
            activeCount: 0
          };
          buckets.set(entry.key, bucket);
        }
        bucket.lines.push(line);
        const doc = line?.doc;
        const docId = doc?.id != null ? String(doc.id) : '';
        if (docId && !bucket._docIds.has(docId)) {
          bucket._docIds.add(docId);
          bucket.docs.push(doc);
        }
        const isRev = String(doc?.status || '').toLowerCase() === 'reversed' || Boolean(doc?.reversed_by_doc_id) || Boolean(doc?.is_reversed);
        if (!isRev) {
          const amt = Number(line?.lineAmount) || 0;
          bucket.sum += amt;
          if (amt > 0) bucket.inflow += amt;
          else if (amt < 0) bucket.outflow += amt;
          bucket.activeCount += 1;
        }
      }

      const arr = [...buckets.values()];
      arr.sort((a, b) => {
        if (a.empty !== b.empty) return a.empty ? 1 : -1;
        if (def.type === 'date') return String(b.sortValue).localeCompare(String(a.sortValue));
        if (def.type === 'number') return b.sortValue - a.sortValue;
        if (def.type === 'side') return String(a.sortValue).localeCompare(String(b.sortValue));
        return String(a.label).localeCompare(String(b.label), 'de', { sensitivity: 'base' });
      });

      const hasNext = level + 1 < keys.length;
      for (const node of arr) {
        node.sum = Math.round(node.sum * 100) / 100 || 0;
        node.inflow = Math.round(node.inflow * 100) / 100 || 0;
        node.outflow = Math.round(node.outflow * 100) / 100 || 0;
        node.count = node.lines.length;
        node.docCount = node._docIds.size;
        delete node._docIds;
        node.children = hasNext ? buildLevel(node.lines, level + 1, node.path) : null;
      }
      return arr;
    };

    return buildLevel(lines || [], 0, '');
  }

  const api = {
    PROFILES, parseNumber, parseDate, shiftDate, extractPurposeDate, effectiveDocDate, stripSensitive, detectProfile, parseRows, looksLikeTransfer, pairTransfers, pairDepotTransfers,
    extractCreditorAndPurpose, parseAmountFilter, matchesAmountFilter, isValidIsoDate, expandAccountIds, expandAccountIdList, isClearing4990Doc, filterDocuments, filterDocumentsByCostObjects,
    DOC_TYPE_KEYS, DOC_TYPE_BASE_CLASSES, DOC_TYPE_CONFIG, getDocNumber, getDocBadgeParts, resolveDocType, getDocBadgeClasses, normalizeDocQuery, scoreDocNumberMatch,
    GROUP_DEFS, buildDocumentGroups, buildLineGroups, summarizeDocuments,
    hasPositionLevelFilter, expandDocumentLines, summarizeLines,
    findDuplicateGroups, findImportDuplicates
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FinParse = api;
})(typeof window !== 'undefined' ? window : globalThis);
