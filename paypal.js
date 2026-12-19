// Stash: PayPal-Aktivitätsbericht (CSV) einlesen und mit offenen Bankumsätzen (4990) abgleichen.
// DOM-/netzwerkfrei – im Browser global `FinPayPal`, in Node per require().
// ACHTUNG: Spaltennamen des PayPal-Exports sind aus dem Gedächtnis (de/en, mit Aliassen) – mit einer echten Datei gegenprüfen.
(function (root) {
  'use strict';

  const P = (typeof module !== 'undefined' && module.exports) ? require('./parse.js') : root.FinParse;

  const COLS = {
    date: ['Datum', 'Date'],
    time: ['Uhrzeit', 'Time'],
    name: ['Name'],
    type: ['Typ', 'Type'],
    status: ['Status'],
    currency: ['Währung', 'Currency'],
    net: ['Netto', 'Net'],
    gross: ['Brutto', 'Gross'],
    fee: ['Entgelt', 'Gebühr', 'Gebuehr', 'Fee'],
    code: ['Transaktionscode', 'Transaction ID'],
    related: ['Zugehöriger Transaktionscode', 'Reference Txn ID'],
    item: ['Artikelbezeichnung', 'Item Title'],
    subject: ['Betreff', 'Subject'],
    note: ['Hinweis', 'Note']
  };
  // Buchungsarten, die keine Zahlung an/von einem Dritten sind (Umrechnung, Bankeinzug zum Aufladen, Einbehalt …)
  const BANK_DEPOSIT_RE = /bankgutschrift|bank deposit|abbuchung vom bankkonto|bank withdrawal/i;
  const SKIP_TYPE_RE = /umrechnung|conversion|bankgutschrift|bank deposit|einbehalt|\bhold\b|freigabe|release|auszahlung|withdrawal|autorisierung|authorization|abbuchung vom bankkonto|bank withdrawal/i;
  const DONE_RE = /abgeschlossen|completed|gebucht|cleared/i;
  const CANCELED_RE = /storniert|abgebrochen|cancelled|canceled|fehlgeschlagen|failed|abgelehnt|denied|reversed/i;
  const PENDING_RE = /ausstehend|pending|offen|in bearbeitung/i;

  const STOP_TOKENS = new Set([
    'gmbh', 'sarl', 'ltd', 'inc', 'llc', 'corp', 'and', 'the', 'for', 'der', 'die', 'das',
    'und', 'von', 'mit', 'aus', 'bei', 'paypal', 'europe', 'cie', 'payment', 'zahlung',
    'shop', 'store', 'online', 'express', 'checkout', 'website', 'web'
  ]);

  const toCents = v => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 100) : NaN;
  };
  const fromCents = c => Math.round(c) / 100;
  const parseToleranceDays = (val, fallback = 5) => {
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  };
  const shiftIso = (isoDate, deltaDays) => {
    const d = P.parseDate(isoDate);
    if (!d) return '';
    const ms = Date.parse(d + 'T00:00:00Z');
    return Number.isFinite(ms) ? new Date(ms + deltaDays * 86400000).toISOString().slice(0, 10) : '';
  };
  const dayDiff = (a, b) => {
    const da = P.parseDate(a);
    const db = P.parseDate(b);
    if (!da || !db) return Infinity;
    return Math.abs(Date.parse(da + 'T00:00:00Z') - Date.parse(db + 'T00:00:00Z')) / 86400000;
  };
  const clean = h => String(h || '').replace(/^\uFEFF/, '').trim();
  const normKey = h => clean(h).toLowerCase().replace(/\s+/g, ' ');

  function pick(o, key) {
    for (const k of COLS[key]) {
      if (o[k] != null && String(o[k]).trim() !== '') return String(o[k]).trim();
    }
    const lowerMap = new Map(Object.keys(o).map(ok => [normKey(ok), ok]));
    for (const k of COLS[key]) {
      const actual = lowerMap.get(normKey(k));
      if (actual && o[actual] != null && String(o[actual]).trim() !== '') return String(o[actual]).trim();
    }
    return '';
  }

  function hasColumn(cells, aliases) {
    const normCells = new Set(cells.map(normKey));
    return aliases.some(a => normCells.has(normKey(a)));
  }

  // rows = Array von Zeilen-Arrays (PapaParse ohne header-Option). Liefert Kopfzeilenposition oder -1.
  function findHeader(rows) {
    for (let i = 0; i < Math.min(rows.length, 30); i++) {
      const cells = rows[i].map(clean);
      if (hasColumn(cells, COLS.code) && (hasColumn(cells, COLS.gross) || hasColumn(cells, COLS.net))) return i;
    }
    return -1;
  }

  function extractTokens(payment) {
    const raw = [payment.name, payment.code].filter(Boolean).join(' ').toLowerCase();
    const out = new Set();
    for (const tok of raw.split(/[^a-z0-9äöüß]+/i)) {
      if (tok.length >= 3 && !STOP_TOKENS.has(tok)) out.add(tok);
    }
    return [...out];
  }

  function textMatchesHintOrCode(text, payment, hint) {
    const hay = String(text || '');
    const hayLow = hay.toLowerCase();
    if (payment.code && payment.code.length >= 4 && hayLow.includes(String(payment.code).toLowerCase())) {
      return 'code';
    }
    if (hint && hint.test(hay)) return 'hint';
    return '';
  }

  function textMatchesMerchantToken(text, payment) {
    const hayLow = String(text || '').toLowerCase();
    if (!hayLow) return '';
    const tokens = extractTokens(payment);
    return tokens.find(t => hayLow.includes(t)) || '';
  }

  function classifyExclusion(date, amountCents, type, status, cur) {
    if (cur && cur.toUpperCase() !== 'EUR') return { bucket: 'foreign', reason: 'Fremdwährung' };
    if (!date) return { bucket: 'skipped', reason: 'Datum' };
    if (!Number.isFinite(amountCents) || amountCents === 0) return { bucket: 'skipped', reason: 'Betrag' };
    if (SKIP_TYPE_RE.test(type)) {
      if (/umrechnung|conversion/i.test(type)) return { bucket: 'skipped', reason: 'Umrechnung' };
      if (BANK_DEPOSIT_RE.test(type)) return { bucket: 'skipped', reason: 'Bankbuchung' };
      return { bucket: 'skipped', reason: 'Typ' };
    }
    const st = status || 'Abgeschlossen';
    if (!DONE_RE.test(st)) {
      if (CANCELED_RE.test(st)) return { bucket: 'skipped', reason: 'Storniert' };
      if (PENDING_RE.test(st)) return { bucket: 'skipped', reason: 'Ausstehend' };
      return { bucket: 'skipped', reason: 'Status' };
    }
    return null;
  }

  // Liefert { payments[], skipped, foreignCurrency, excluded[] }.
  // payment = { code, date, name, type, amount (netto, mit Vorzeichen), grossAmount, netAmount, feeAmount, amountCents, description, positions }
  function parseRows(rows) {
    const hi = findHeader(rows);
    if (hi < 0) throw new Error('Kein PayPal-Aktivitätsbericht erkannt (Spalte „Transaktionscode“ fehlt).');
    const header = rows[hi].map(clean);
    const objs = rows.slice(hi + 1)
      .filter(r => r.some(c => String(c).trim() !== ''))
      .map(r => { const o = {}; header.forEach((h, i) => { if (h) o[h] = r[i] == null ? '' : String(r[i]).trim(); }); return o; });

    let skipped = 0, foreignCurrency = 0;
    const excluded = [];
    const all = [];
    const deposits = [];
    for (const o of objs) {
      const date = P.parseDate(pick(o, 'date'));
      const time = pick(o, 'time');
      const netRaw = pick(o, 'net');
      const grossRaw = pick(o, 'gross');
      const feeRaw = pick(o, 'fee');
      const netVal = netRaw ? P.parseNumber(netRaw) : NaN;
      const grossVal = grossRaw ? P.parseNumber(grossRaw) : NaN;
      const feeVal = feeRaw ? P.parseNumber(feeRaw) : NaN;
      const netCents = toCents(netVal);
      const grossCents = toCents(grossVal);
      const feeCents = Number.isFinite(toCents(feeVal)) ? toCents(feeVal) : 0;

      // Netto bevorzugen; falls Netto fehlt oder 0,00 ist, aber Brutto gesetzt ist, auf Brutto zurückfallen
      const effectiveCents = (Number.isFinite(netCents) && netCents !== 0)
        ? netCents
        : (Number.isFinite(grossCents) && grossCents !== 0 ? grossCents : (Number.isFinite(netCents) ? netCents : grossCents));
      const amount = Number.isFinite(effectiveCents) ? fromCents(effectiveCents) : NaN;
      const type = pick(o, 'type');
      const status = pick(o, 'status');
      const cur = pick(o, 'currency');
      const name = pick(o, 'name');
      const code = pick(o, 'code');

      if (date && Number.isFinite(effectiveCents) && effectiveCents > 0 && BANK_DEPOSIT_RE.test(type) && (!cur || cur.toUpperCase() === 'EUR')) {
        deposits.push({ code, related: pick(o, 'related'), date, time, amount, amountCents: effectiveCents });
      }

      const excl = classifyExclusion(date, effectiveCents, type, status, cur);
      if (excl) {
        if (excl.bucket === 'foreign') foreignCurrency++;
        else skipped++;
        excluded.push({
          code,
          date: date || pick(o, 'date'),
          name: name || type || '',
          amount: Number.isFinite(amount) ? amount : 0,
          currency: cur || 'EUR',
          status,
          type,
          reason: excl.reason
        });
        continue;
      }

      const what = pick(o, 'item') || pick(o, 'subject') || pick(o, 'note');
      all.push({
        code,
        related: pick(o, 'related'),
        date,
        time,
        name,
        type,
        amount,
        amountCents: effectiveCents,
        netAmount: Number.isFinite(netCents) ? fromCents(netCents) : amount,
        grossAmount: Number.isFinite(grossCents) ? fromCents(grossCents) : amount,
        grossCents: Number.isFinite(grossCents) ? grossCents : effectiveCents,
        feeAmount: fromCents(feeCents),
        feeCents,
        description: P.stripSensitive([name, what].filter(Boolean).join(': ')).slice(0, 120)
      });
    }

    // Warenkorb-Zeilen: Kindzeilen mit „Zugehörigem Transaktionscode“ ersetzen die Gesamtposition, wenn ihre Summe passt.
    const byCode = new Map(all.filter(p => p.code).map(p => [p.code, p]));
    const children = new Map();
    for (const p of all) {
      const parent = p.related && byCode.get(p.related);
      if (parent && parent !== p && Math.sign(parent.amountCents) === Math.sign(p.amountCents)) {
        if (!children.has(parent.code)) children.set(parent.code, []);
        children.get(parent.code).push(p);
      }
    }
    const isChild = new Set([...children.values()].flat());
    const payments = [];
    for (const p of all) {
      if (isChild.has(p)) continue;
      const kids = children.get(p.code);
      const kidSumCents = kids ? kids.reduce((s, k) => s + k.amountCents, 0) : 0;
      const useKids = kids && Math.abs(kidSumCents - p.amountCents) <= 1;
      payments.push({
        code: p.code,
        date: p.date,
        time: p.time,
        name: p.name,
        type: p.type,
        amount: p.amount,
        amountCents: p.amountCents,
        netAmount: p.netAmount,
        grossAmount: p.grossAmount,
        grossCents: p.grossCents,
        feeAmount: p.feeAmount,
        feeCents: p.feeCents,
        description: p.description,
        positions: useKids
          ? kids.map(k => ({ amount: k.amount, description: k.description }))
          : [{ amount: p.amount, description: p.description }]
      });
      // Kindzeilen, deren Summe nicht passt, werden nicht als eigene Zahlung geführt (Gesamtposition bleibt maßgeblich)
    }

    // Bankgutschrift auf PayPal-Konto (positiv in PayPal, oft Status „Ausstehend“) liefert den tatsächlichen Bankabbuchungsbetrag
    // (wichtig bei Teilzahlung aus PayPal-Guthaben, z. B. Zahlung -35,84 € und Bankgutschrift +10,84 € → Bank -10,84 €).
    for (const dep of deposits) {
      const cands = payments.filter(p =>
        p.bankAmount == null && p.amountCents < 0 && dep.amountCents <= Math.abs(p.amountCents) + 1 &&
        ((dep.related && p.code && dep.related === p.code) || (dep.date === p.date && dep.time && p.time && dep.time === p.time))
      ).sort((a, b) => Math.abs(dep.amountCents - Math.abs(a.amountCents)) - Math.abs(dep.amountCents - Math.abs(b.amountCents)));
      if (!cands.length) continue;
      const p = cands[0];
      p.bankAmount = fromCents(-dep.amountCents);
      p.bankAmountCents = -dep.amountCents;
      if (Math.abs(p.bankAmountCents - p.amountCents) > 1) {
        if (p.positions.length === 1) p.positions[0].amount = p.bankAmount;
        else p.unsplit = true;
      }
    }
    return { payments, skipped, foreignCurrency, excluded };
  }

  function formatEur(n) {
    const val = Number(n) || 0;
    return `${val >= 0 ? '+' : ''}${val.toFixed(2).replace('.', ',')} €`;
  }

  function diagnosePayment(p, openDocs, assignedDocs, maxDays, hint) {
    const matchCents = p.bankAmountCents != null ? p.bankAmountCents : (p.amountCents != null ? p.amountCents : toCents(p.bankAmount != null ? p.bankAmount : p.amount));
    const grossCents = p.grossCents != null ? p.grossCents : toCents(p.grossAmount != null ? p.grossAmount : matchCents / 100);
    const amountSet = new Set([matchCents]);
    if (Number.isFinite(grossCents) && grossCents !== matchCents) amountSet.add(grossCents);

    // 1. Bereits zugeordnet (in nicht-4990 Pool)?
    if (assignedDocs && assignedDocs.length) {
      const assignedMatch = assignedDocs
        .map(d => ({ doc: d, docCents: toCents(d.amount), diff: dayDiff(d.posting_date, p.date) }))
        .filter(x => Number.isFinite(x.docCents) && Math.abs(x.docCents - matchCents) <= 1 && Math.sign(x.docCents) === Math.sign(matchCents) && x.diff <= maxDays &&
          (textMatchesHintOrCode(x.doc.text, p, hint) || textMatchesMerchantToken(x.doc.text, p)))
        .sort((a, b) => a.diff - b.diff)[0];
      if (assignedMatch) {
        return {
          payment: p,
          reason: 'assigned',
          reasonLabel: 'Bereits zugeordnet',
          shortReason: 'Zugeordnet',
          detail: `Bereits gebucht am ${assignedMatch.doc.posting_date}${assignedMatch.doc.account_id ? ` (Konto ${assignedMatch.doc.account_id})` : ''}`,
          candidate: assignedMatch.doc
        };
      }
    }

    // 2. Vorzeichen-Differenz oder Brutto/Netto/Gebühren-Abweichung auf offenem 4990-Beleg?
    const signMatch = openDocs
      .map(d => ({ doc: d, docCents: toCents(d.amount), diff: dayDiff(d.posting_date, p.date) }))
      .filter(x => Number.isFinite(x.docCents) && x.diff <= maxDays &&
        Math.abs(Math.abs(x.docCents) - Math.abs(matchCents)) <= 1 &&
        Math.sign(x.docCents) !== Math.sign(matchCents) &&
        (textMatchesHintOrCode(x.doc.text, p, hint) || textMatchesMerchantToken(x.doc.text, p)))
      .sort((a, b) => a.diff - b.diff)[0];
    if (signMatch) {
      return {
        payment: p,
        reason: 'sign_or_fee',
        reasonLabel: 'Vorzeichen/Gebühr',
        shortReason: 'Vorzeichen',
        detail: `Offener Bankumsatz ${signMatch.doc.posting_date} hat umgekehrtes Vorzeichen (${formatEur(signMatch.doc.amount)})`,
        candidate: signMatch.doc
      };
    }

    // Brutto/Netto- oder Gebühren-Abweichung
    const feeDelta = Math.abs(p.feeCents || 0);
    if (feeDelta > 0 || (Number.isFinite(grossCents) && grossCents !== matchCents)) {
      const tol = Math.max(feeDelta, Math.abs(grossCents - matchCents)) + 1;
      const feeMatch = openDocs
        .map(d => ({ doc: d, docCents: toCents(d.amount), diff: dayDiff(d.posting_date, p.date) }))
        .filter(x => Number.isFinite(x.docCents) && x.diff <= maxDays &&
          Math.sign(x.docCents) === Math.sign(matchCents) &&
          Math.abs(x.docCents - matchCents) > 1 &&
          Math.abs(x.docCents - matchCents) <= tol &&
          (textMatchesHintOrCode(x.doc.text, p, hint) || textMatchesMerchantToken(x.doc.text, p)))
        .sort((a, b) => a.diff - b.diff)[0];
      if (feeMatch) {
        return {
          payment: p,
          reason: 'sign_or_fee',
          reasonLabel: 'Vorzeichen/Gebühr',
          shortReason: 'Gebühr',
          detail: `Offener Bankumsatz ${feeMatch.doc.posting_date}: ${formatEur(feeMatch.doc.amount)} vs. CSV ${formatEur(fromCents(matchCents))} (Gebühr/Brutto)`,
          candidate: feeMatch.doc
        };
      }
    }

    // 3. Passender Betrag + Hint/Token, aber außerhalb des Datums-Toleranzfensters?
    const outOfWindow = openDocs
      .map(d => ({ doc: d, docCents: toCents(d.amount), diff: dayDiff(d.posting_date, p.date) }))
      .filter(x => Number.isFinite(x.docCents) &&
        Math.sign(x.docCents) === Math.sign(matchCents) &&
        [...amountSet].some(a => Math.abs(x.docCents - a) <= 1) &&
        x.diff > maxDays &&
        (textMatchesHintOrCode(x.doc.text, p, hint) || textMatchesMerchantToken(x.doc.text, p)))
      .sort((a, b) => a.diff - b.diff)[0];
    if (outOfWindow) {
      const diffRounded = Math.round(outOfWindow.diff);
      return {
        payment: p,
        reason: 'date_window',
        reasonLabel: `Datum > ±${maxDays}d`,
        shortReason: `Datum ±${diffRounded}d`,
        detail: `Offener Bankumsatz ${outOfWindow.doc.posting_date} (${diffRounded} Tage Versatz)`,
        candidate: outOfWindow.doc
      };
    }

    // 4. Passender Betrag im Zeitfenster, aber ohne PayPal-/Händler-Treffer → Händler-Abweichung
    const foreignSameAmt = openDocs
      .map(d => ({ doc: d, docCents: toCents(d.amount), diff: dayDiff(d.posting_date, p.date) }))
      .filter(x => Number.isFinite(x.docCents) &&
        Math.sign(x.docCents) === Math.sign(matchCents) &&
        Math.abs(x.docCents - matchCents) <= 1 &&
        x.diff <= maxDays)
      .sort((a, b) => a.diff - b.diff)[0];
    if (foreignSameAmt) {
      return {
        payment: p,
        reason: 'merchant_mismatch',
        reasonLabel: 'Händler-Abweichung',
        shortReason: 'Händler',
        detail: `Offener 4990-Beleg am ${foreignSameAmt.doc.posting_date} ohne PayPal-/Händler-Treffer (${foreignSameAmt.doc.text || 'unbekannt'})`,
        candidate: foreignSameAmt.doc
      };
    }

    // 5. Kein 4990-Kandidat
    return {
      payment: p,
      reason: 'no_amount',
      reasonLabel: 'Kein 4990-Kandidat',
      shortReason: 'Kein 4990',
      detail: 'Kein offener 4990-Bankumsatz mit passendem Betrag gefunden',
      candidate: null
    };
  }

  // docs: [{ id, posting_date, amount (Bankseite, mit Vorzeichen), text (Händler + Verwendungszweck) }]
  // optionsOrMaxDays: Zahl (Legacy maxDays) oder { maxDays = 5, hint = /paypal/i, assignedDocs = [] }
  // Rückgabe: { matches, unmatched, diagnostics, reasonCounts, maxDays }
  function matchPayments(payments, docs, optionsOrMaxDays = 5, hintArg = /paypal/i) {
    let maxDays = 5;
    let hint = hintArg;
    let assignedDocs = [];
    if (optionsOrMaxDays && typeof optionsOrMaxDays === 'object') {
      maxDays = parseToleranceDays(optionsOrMaxDays.maxDays, 5);
      hint = optionsOrMaxDays.hint !== undefined ? optionsOrMaxDays.hint : /paypal/i;
      assignedDocs = Array.isArray(optionsOrMaxDays.assignedDocs) ? optionsOrMaxDays.assignedDocs : [];
    } else if (optionsOrMaxDays != null) {
      maxDays = parseToleranceDays(optionsOrMaxDays, 5);
    }

    const used = new Set();
    const matches = [], unmatched = [], diagnostics = [];
    const sortedPayments = [...payments].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    const openDocs = (docs || []).filter(d => d && d.id != null);

    for (const p of sortedPayments) {
      const matchAmt = p.bankAmount != null ? p.bankAmount : p.amount;
      const matchCents = p.bankAmountCents != null ? p.bankAmountCents : (p.amountCents != null ? p.amountCents : toCents(matchAmt));
      const grossCents = p.grossCents != null ? p.grossCents : matchCents;

      const sortedDate = P.parseDate(p.date) || p.date;
      const pNorm = sortedDate === p.date ? p : { ...p, date: sortedDate };
      // Stufe 1: Primär-Match (Betrag ±1 Cent, gleiches Vorzeichen, ≤ maxDays, PayPal-Hinweis oder Transaktionscode als Bonus)
      let matchMode = 'primary';
      let cands = openDocs
        .filter(d => {
          if (used.has(d.id)) return false;
          const dc = toCents(d.amount);
          if (!Number.isFinite(dc) || Math.sign(dc) !== Math.sign(matchCents)) return false;
          if (Math.abs(dc - matchCents) > 1) return false;
          if (dayDiff(d.posting_date, pNorm.date) > maxDays) return false;
          if (!hint) return true;
          return Boolean(textMatchesHintOrCode(d.text, pNorm, hint));
        })
        .sort((a, b) => {
          const da = dayDiff(a.posting_date, pNorm.date);
          const db = dayDiff(b.posting_date, pNorm.date);
          if (da !== db) return da - db;
          const ca = textMatchesHintOrCode(a.text, pNorm, hint) === 'code' ? 0 : 1;
          const cb = textMatchesHintOrCode(b.text, pNorm, hint) === 'code' ? 0 : 1;
          return ca - cb;
        });

      // Stufe 2: Sekundär-/Fallback-Match (Betrag ±1 Cent, gleiches Vorzeichen, ≤ maxDays, Händler-/Referenz-Token im Text)
      if (!cands.length && hint) {
        cands = openDocs
          .filter(d => {
            if (used.has(d.id)) return false;
            const dc = toCents(d.amount);
            if (!Number.isFinite(dc) || Math.sign(dc) !== Math.sign(matchCents)) return false;
            if (Math.abs(dc - matchCents) > 1) return false;
            if (dayDiff(d.posting_date, pNorm.date) > maxDays) return false;
            return Boolean(textMatchesMerchantToken(d.text, pNorm));
          })
          .sort((a, b) => dayDiff(a.posting_date, pNorm.date) - dayDiff(b.posting_date, pNorm.date));
        if (cands.length) matchMode = 'fallback_token';
      }

      // Stufe 2b: Brutto-Match, falls Netto durch PayPal-Gebühr abweicht und Hinweis/Token passt
      if (!cands.length && Number.isFinite(grossCents) && grossCents !== matchCents) {
        cands = openDocs
          .filter(d => {
            if (used.has(d.id)) return false;
            const dc = toCents(d.amount);
            if (!Number.isFinite(dc) || Math.sign(dc) !== Math.sign(grossCents)) return false;
            if (Math.abs(dc - grossCents) > 1) return false;
            if (dayDiff(d.posting_date, p.date) > maxDays) return false;
            if (!hint) return true;
            return Boolean(textMatchesHintOrCode(d.text, p, hint) || textMatchesMerchantToken(d.text, p));
          })
          .sort((a, b) => dayDiff(a.posting_date, p.date) - dayDiff(b.posting_date, p.date));
        if (cands.length) matchMode = 'fallback_gross';
      }

      if (!cands.length) {
        unmatched.push(p);
        diagnostics.push(diagnosePayment(p, openDocs.filter(d => !used.has(d.id)), assignedDocs, maxDays, hint));
        continue;
      }

      used.add(cands[0].id);
      const best = cands[0];
      const ambiguous = cands.length > 1 &&
        dayDiff(cands[1].posting_date, p.date) === dayDiff(best.posting_date, p.date);
      matches.push({ payment: p, docId: best.id, ambiguous, matchMode });
    }

    const reasonCounts = {};
    for (const d of diagnostics) {
      reasonCounts[d.reasonLabel] = (reasonCounts[d.reasonLabel] || 0) + 1;
    }

    return { matches, unmatched, diagnostics, reasonCounts, maxDays };
  }

  const api = { parseRows, matchPayments, findHeader, toCents, dayDiff, shiftIso };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FinPayPal = api;
})(typeof window !== 'undefined' ? window : globalThis);
