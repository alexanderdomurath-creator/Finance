// portfolio.js – DOM-freie Depot-Nebenbuch-Logik & DKB-Wertpapierabrechnungs-PDF-Parser
// UMD / CommonJS: window.FinPortfolio im Browser, require('./portfolio.js') in Node-Tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FinPortfolio = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TXN_TYPES = {
    buy: 'Kauf',
    sell: 'Verkauf',
    dividend: 'Ausschüttung',
    transfer_in: 'Einbuchung',
    transfer_out: 'Ausbuchung'
  };

  const VALID_TXN_TYPES = new Set(Object.keys(TXN_TYPES));
  const VALID_BROKERS = new Set(['DKB', 'Trade Republic']);

  const round = (n, decimals = 2) => {
    const f = Math.pow(10, decimals);
    return Math.round((Number(n) + Number.EPSILON) * f) / f;
  };

  /**
   * Parst deutsche (1.234,56) und englische (1234.56) Zahlenformate robust.
   * Gibt null zurück, wenn kein gültiger Zahlenwert vorliegt.
   */
  function parseNumber(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    let s = String(raw ?? '').trim();
    if (!s) return null;
    s = s.replace(/[€$£\s\u00A0]|EUR|USD|CHF|GBP|Stück|St\.|Stk\.?/gi, '').trim();
    let sign = 1;
    if (/^\(.*\)$/.test(s)) {
      sign = -1;
      s = s.slice(1, -1).trim();
    }
    if (s.endsWith('-') && !s.startsWith('-')) {
      sign = -1;
      s = s.slice(0, -1).trim();
    }
    if (s.startsWith('-')) {
      sign = -1;
      s = s.slice(1).trim();
    } else if (s.startsWith('+')) {
      s = s.slice(1).trim();
    }
    if (!s) return null;

    const hasComma = s.includes(',');
    const hasDot = s.includes('.');
    if (hasComma && hasDot) {
      if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
        // Deutsches Format: 1.234,56
        s = s.replace(/\./g, '').replace(',', '.');
      } else {
        // Englisches Format: 1,234.56
        s = s.replace(/,/g, '');
      }
    } else if (hasComma) {
      s = s.replace(',', '.');
    } else if (hasDot && /^\d{1,3}(\.\d{3})+$/.test(s)) {
      // Tausenderpunkte ohne Dezimalteil, z. B. 1.000
      s = s.replace(/\./g, '');
    }
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    return sign * n;
  }

  /**
   * Normalisiert API-Dezimalzahlen (Punkt-Dezimal) ohne bestehende Werte durch Fehler zu überschreiben.
   */
  function normalizeApiPrice(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : null;
    const s = String(raw ?? '').trim().replace(/\s+/g, '');
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  /**
   * Konvertiert TT.MM.JJJJ oder JJJJ-MM-TT in ISO JJJJ-MM-TT.
   */
  function parseDate(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return null;
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
    const de = s.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
    if (de) {
      const dd = de[1].padStart(2, '0');
      const mm = de[2].padStart(2, '0');
      return `${de[3]}-${mm}-${dd}`;
    }
    const deShort = s.match(/(\d{1,2})\.(\d{1,2})\.(\d{2})\b/);
    if (deShort) {
      const dd = deShort[1].padStart(2, '0');
      const mm = deShort[2].padStart(2, '0');
      const yy = Number(deShort[3]) >= 70 ? `19${deShort[3]}` : `20${deShort[3]}`;
      return `${yy}-${mm}-${dd}`;
    }
    return null;
  }

  function formatDeDate(iso) {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}.${m[2]}.${m[1]}` : String(iso || '');
  }

  /**
   * Erzeugt einen deterministischen Dubletten-Schlüssel aus Datum, ISIN, Stückzahl und Betrag.
   */
  function txnDedupeKey(txn) {
    const date = parseDate(txn?.trade_date) || String(txn?.trade_date || '').trim();
    const isin = String(txn?.isin || '').trim().toUpperCase();
    const shares = round(Math.abs(Number(txn?.shares || 0)), 4).toFixed(4);
    const amount = round(Math.abs(Number(txn?.total_amount || 0)), 2).toFixed(2);
    return `${date}|${isin}|${shares}|${amount}`;
  }

  /**
   * Prüft, ob eine Transaktion bereits in existingTxns vorhanden ist (Datum, ISIN, Stückzahl, Betrag).
   */
  function findDuplicateTxn(candidate, existingTxns = []) {
    if (!candidate) return null;
    const cDate = parseDate(candidate.trade_date) || String(candidate.trade_date || '').trim();
    const cIsin = String(candidate.isin || '').trim().toUpperCase();
    const cShares = Math.abs(Number(candidate.shares || 0));
    const cAmount = Math.abs(Number(candidate.total_amount || 0));
    if (!cDate || !cIsin) return null;

    for (const ex of existingTxns || []) {
      const eDate = parseDate(ex.trade_date) || String(ex.trade_date || '').trim();
      const eIsin = String(ex.isin || '').trim().toUpperCase();
      if (eDate !== cDate || eIsin !== cIsin) continue;
      const eShares = Math.abs(Number(ex.shares || 0));
      const eAmount = Math.abs(Number(ex.total_amount || 0));
      if (Math.abs(eShares - cShares) <= 0.0005 && round(Math.abs(eAmount - cAmount), 2) <= 0.01) {
        return ex;
      }
    }
    return null;
  }

  /**
   * Parst eine DKB-Wertpapierabrechnung (extrahiertes PDF-Textformat aus pdf.js).
   * Unterstützt Kauf/Ausführung, Verkauf, Ausschüttung/Dividende/Ertrag und Ein-/Ausbuchung/Depotübertrag.
   */
  function parseDkbPdfText(rawText, fileName = '') {
    const text = String(rawText || '').replace(/\u00A0/g, ' ').replace(/\r/g, '\n');
    const lines = text.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const joined = lines.join('\n');

    // 1. Transaktionsart erkennen
    let txnType = 'buy';
    const headerSample = lines.slice(0, 20).join(' ');
    if (/depotübertrag.*ausgang|ausbuchung|übertrag\s+aus/i.test(headerSample) || /\bausbuchung\b/i.test(joined)) {
      txnType = 'transfer_out';
    } else if (/einbuchung|depotübertrag|übertrag\s+in/i.test(headerSample) || /\beinlieferung\b/i.test(joined)) {
      txnType = 'transfer_in';
    } else if (/ausschüttung|dividende|ertragsgutschrift|ertragsabrechnung|kapitalmaßnahme.*ertrag/i.test(headerSample) || /ausschüttungsgleiche|ausschüttung\s+pro\s+stück/i.test(joined)) {
      txnType = 'dividend';
    } else if (/\bverkauf\b|wertpapierabrechnung\s+verkauf/i.test(headerSample)) {
      txnType = 'sell';
    } else if (/\bkauf\b|ausführung|sparplan|wertpapierabrechnung\s+kauf/i.test(headerSample)) {
      txnType = 'buy';
    }

    // 2. ISIN erkennen (Standard 12 Zeichen: 2 Buchstaben + 9 Alphanumerisch + 1 Prüfziffer)
    let isin = '';
    const isinLabeled = joined.match(/ISIN[:\s]+([A-Z]{2}[A-Z0-9]{9}\d)/i);
    if (isinLabeled) {
      isin = isinLabeled[1].toUpperCase();
    } else {
      const isinGeneric = joined.match(/\b([A-Z]{2}[A-Z0-9]{9}\d)\b/);
      if (isinGeneric) isin = isinGeneric[1].toUpperCase();
    }

    // 3. Wertpapierbezeichnung erkennen
    let name = '';
    const wpLabelIdx = lines.findIndex(l => /Wertpapierbezeichnung/i.test(l));
    if (wpLabelIdx >= 0) {
      const sameLine = lines[wpLabelIdx].replace(/.*Wertpapierbezeichnung[:\s]*/i, '').trim();
      const nextLine = lines[wpLabelIdx + 1] || '';
      const candidate = sameLine && !/^ISIN|^WKN|^Stück|^Nominale/i.test(sameLine)
        ? sameLine
        : nextLine;
      name = candidate
        .replace(/\b[A-Z]{2}[A-Z0-9]{9}\d\b.*/g, '')
        .replace(/\s*\([A-Z0-9]{6}\)\s*$/g, '')
        .trim();
    }
    if (!name && isin) {
      const isinLineIdx = lines.findIndex(l => l.toUpperCase().includes(isin));
      if (isinLineIdx > 0) {
        const prev = lines[isinLineIdx - 1];
        if (prev && prev.length >= 3 && !/Wertpapier|Abrechnung|Seite|Nominal|Stück/i.test(prev)) {
          name = prev.replace(/\s*\([A-Z0-9]{6}\)\s*$/g, '').trim();
        }
      }
      if (!name && isinLineIdx >= 0) {
        const cleaned = lines[isinLineIdx].replace(new RegExp(isin, 'i'), '').replace(/\bISIN\b[:\s]*/i, '').replace(/\bWKN\b[:\s]*[A-Z0-9]{6}/i, '').replace(/[()]/g, '').trim();
        if (cleaned.length >= 3) name = cleaned;
      }
    }
    if (!name && fileName) {
      name = String(fileName).replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim();
    }

    // 4. Stückzahl extrahieren
    let shares = 0;
    const sharesPatterns = [
      /(?:Nominale|Stückzahl|Stück|Bestand)[:\s]*(?:Stück\s*)?([\d.,]+)/i,
      /([\d.,]+)\s*Stück\b/i,
      /Stück\s+([\d.,]+)/i
    ];
    for (const pat of sharesPatterns) {
      const m = joined.match(pat);
      if (m) {
        const val = parseNumber(m[1]);
        if (val !== null && val > 0) {
          shares = val;
          break;
        }
      }
    }

    // 5. Ausführungskurs / Ausschüttung pro Stück
    let pricePerShare = 0;
    const pricePatterns = [
      /(?:Ausführungskurs|Kurs|Ausschüttung\s+pro\s+Stück|Dividende\s+pro\s+Stück|Ertrag\s+pro\s+Stück)[:\s]*([\d.,]+)\s*(?:EUR|USD|CHF|€)?/i
    ];
    for (const pat of pricePatterns) {
      const m = joined.match(pat);
      if (m) {
        const val = parseNumber(m[1]);
        if (val !== null && val > 0) {
          pricePerShare = val;
          break;
        }
      }
    }

    // 6. Gebühren / Provision / Orderentgelt
    let fees = 0;
    const feePatterns = [
      /(?:Provision|Orderentgelt|Handelsplatzentgelt|Transaktionsentgelt|Ausführungsplatzentgelt|Courtage|Fremde\s+Spesen)[:\s]*(-?[\d.,]+)\s*(?:EUR|€)/gi
    ];
    let foundFee = false;
    for (const pat of feePatterns) {
      let m;
      while ((m = pat.exec(joined)) !== null) {
        const val = parseNumber(m[1]);
        if (val !== null && val !== 0) {
          fees += Math.abs(val);
          foundFee = true;
        }
      }
    }
    if (foundFee) fees = round(fees, 2);

    // 7. Gesamtbetrag (Ausmachender Betrag / Gutschrift / Kurswert)
    let totalAmount = 0;
    const totalPatterns = [
      /(?:Ausmachender\s+Betrag|Zu\s+Lasten\s+[^\n]*?|Zu\s+Gunsten\s+[^\n]*?|Gutschrift|Abrechnungsbetrag|Endbetrag)[:\s]*(-?[\d.,]+-?)\s*(?:EUR|€)?/i,
      /Kurswert[:\s]*(-?[\d.,]+-?)\s*(?:EUR|€)?/i
    ];
    for (const pat of totalPatterns) {
      const m = joined.match(pat);
      if (m) {
        const val = parseNumber(m[1]);
        if (val !== null && Math.abs(val) > 0) {
          totalAmount = round(Math.abs(val), 2);
          break;
        }
      }
    }
    if (!totalAmount && shares > 0 && pricePerShare > 0 && txnType !== 'dividend') {
      const gross = shares * pricePerShare;
      totalAmount = round(txnType === 'sell' ? Math.max(0, gross - fees) : gross + fees, 2);
    }
    if (!pricePerShare && shares > 0 && totalAmount > 0 && txnType !== 'dividend') {
      const base = txnType === 'sell' ? totalAmount + fees : Math.max(0, totalAmount - fees);
      pricePerShare = round(base / shares, 6);
    }

    // 8. Ausführungsdatum / Schlusstag / Zahlbarkeitstag
    let tradeDate = '';
    const datePatterns = [
      /(?:Schlusstag|Ausführungsdatum|Handelstag|Valuta|Zahlbarkeitstag|Buchungstag|Wertstellung|Datum)[:\s]*(\d{1,2}\.\d{1,2}\.\d{4})/i,
      /(?:Schlusstag|Ausführungsdatum|Handelstag|Valuta|Zahlbarkeitstag|Buchungstag)[:\s]*(\d{1,2}\.\d{1,2}\.\d{2})\b/i
    ];
    for (const pat of datePatterns) {
      const m = joined.match(pat);
      if (m) {
        const parsed = parseDate(m[1]);
        if (parsed) {
          tradeDate = parsed;
          break;
        }
      }
    }
    if (!tradeDate) {
      const anyDate = joined.match(/(\d{2}\.\d{2}\.20\d{2})/);
      if (anyDate) tradeDate = parseDate(anyDate[1]) || '';
    }

    // 9. Broker erkennen (Standard: DKB)
    const broker = /Trade\s+Republic/i.test(joined) ? 'Trade Republic' : 'DKB';

    // 10. Referenz / Ordernummer
    let sourceRef = '';
    const refMatch = joined.match(/(?:Ordernummer|Auftragsnummer|Abrechnungsnummer|Referenz)[:\s#]*([A-Z0-9\-/]{4,32})/i);
    if (refMatch) sourceRef = refMatch[1].trim();

    return {
      isin,
      name: name || isin || 'Unbekanntes Wertpapier',
      txn_type: txnType,
      shares: round(shares, 6),
      price_per_share: round(pricePerShare, 6),
      fees: round(fees, 2),
      total_amount: round(totalAmount, 2),
      trade_date: tradeDate,
      broker,
      source_ref: sourceRef || (fileName ? String(fileName).slice(0, 80) : '')
    };
  }

  /**
   * Berechnet Positionen aus Transaktionen (FIFO-Lots + Durchschnittseinstand) und Position-Stammdaten.
   * Buchgewinne/-verluste bleiben rein informativ im Nebenbuch (kein Einfluss auf GuV/Sparquote).
   */
  function computePositions(txns = [], positionMeta = []) {
    const metaByIsin = new Map();
    for (const p of positionMeta || []) {
      const isin = String(p?.isin || '').trim().toUpperCase();
      if (isin) metaByIsin.set(isin, p);
    }

    const sorted = [...(txns || [])].sort((a, b) => {
      const da = String(a?.trade_date || '');
      const db = String(b?.trade_date || '');
      if (da !== db) return da.localeCompare(db);
      return String(a?.created_at || '').localeCompare(String(b?.created_at || ''));
    });

    const map = new Map();
    const ensure = (isin, fallbackName = '', fallbackBroker = 'DKB') => {
      const key = String(isin || '').trim().toUpperCase();
      if (!map.has(key)) {
        const meta = metaByIsin.get(key) || null;
        map.set(key, {
          isin: key,
          name: meta?.name || fallbackName || key,
          broker: meta?.broker || fallbackBroker || 'DKB',
          ticker_symbol: meta?.ticker_symbol || '',
          currency: String(meta?.currency || 'EUR').toUpperCase(),
          current_price: meta?.current_price !== null && meta?.current_price !== undefined && Number.isFinite(Number(meta.current_price))
            ? Number(meta.current_price)
            : null,
          price_updated_at: meta?.price_updated_at || null,
          price_source: meta?.price_source || 'manual',
          shares: 0,
          lots: [], // FIFO: { shares, costPerShare }
          dividends: 0,
          realized_pnl: 0,
          txn_count: 0,
          last_trade_date: null
        });
      }
      return map.get(key);
    };

    for (const meta of positionMeta || []) {
      if (meta?.isin) ensure(meta.isin, meta.name, meta.broker);
    }

    for (const tx of sorted) {
      const isin = String(tx?.isin || '').trim().toUpperCase();
      if (!isin) continue;
      const pos = ensure(isin, tx.name, tx.broker);
      if (!pos.name && tx.name) pos.name = tx.name;
      if (tx.broker && !metaByIsin.get(isin)?.broker) pos.broker = tx.broker;
      pos.txn_count += 1;
      if (tx.trade_date && (!pos.last_trade_date || tx.trade_date > pos.last_trade_date)) {
        pos.last_trade_date = tx.trade_date;
      }

      const type = String(tx.txn_type || '').trim();
      const shares = Math.max(0, Number(tx.shares || 0));
      const amount = Math.abs(Number(tx.total_amount || 0));
      const pps = Math.max(0, Number(tx.price_per_share || 0));
      const fees = Math.max(0, Number(tx.fees || 0));

      if (type === 'dividend') {
        pos.dividends = round(pos.dividends + amount, 2);
        continue;
      }

      if (type === 'buy' || type === 'transfer_in') {
        if (shares <= 0) continue;
        const totalCost = amount > 0 ? amount : (shares * pps + fees);
        const unitCost = shares > 0 ? totalCost / shares : 0;
        pos.lots.push({ shares, costPerShare: unitCost });
        pos.shares += shares;
      } else if (type === 'sell' || type === 'transfer_out') {
        if (shares <= 0) continue;
        let remaining = shares;
        let costBasisOut = 0;
        while (remaining > 1e-9 && pos.lots.length > 0) {
          const lot = pos.lots[0];
          const take = Math.min(lot.shares, remaining);
          costBasisOut += take * lot.costPerShare;
          lot.shares -= take;
          remaining -= take;
          if (lot.shares <= 1e-9) pos.lots.shift();
        }
        pos.shares = Math.max(0, pos.shares - shares);
        if (type === 'sell' && amount > 0) {
          pos.realized_pnl = round(pos.realized_pnl + (amount - costBasisOut), 2);
        }
      }
    }

    const positions = [];
    let totalCost = 0;
    let totalMarketValue = 0;
    let totalDividends = 0;
    let pricedMarketValue = 0;
    let pricedCost = 0;
    let missingPriceCount = 0;

    for (const pos of map.values()) {
      const shares = round(pos.shares, 6);
      const costBasis = round(pos.lots.reduce((s, lot) => s + lot.shares * lot.costPerShare, 0), 2);
      const avgCost = shares > 1e-9 ? round(costBasis / shares, 4) : 0;
      const hasPrice = shares > 1e-9 && pos.current_price !== null && Number.isFinite(pos.current_price) && pos.current_price > 0;
      const marketValue = hasPrice ? round(shares * pos.current_price, 2) : null;
      const unrealizedPnl = hasPrice ? round(marketValue - costBasis, 2) : null;
      const unrealizedPct = hasPrice && costBasis > 0.005 ? round((unrealizedPnl / costBasis) * 100, 2) : null;

      if (shares > 1e-9) {
        totalCost += costBasis;
        if (hasPrice) {
          totalMarketValue += marketValue;
          pricedMarketValue += marketValue;
          pricedCost += costBasis;
        } else {
          // Für die Gesamt-Marktwert-Anzeige: Position ohne Kurs zählt mit Einstandswert
          totalMarketValue += costBasis;
          missingPriceCount += 1;
        }
      }
      totalDividends += pos.dividends;

      positions.push({
        isin: pos.isin,
        name: pos.name,
        broker: pos.broker,
        ticker_symbol: pos.ticker_symbol,
        currency: pos.currency,
        current_price: pos.current_price,
        price_updated_at: pos.price_updated_at,
        price_source: pos.price_source,
        shares,
        avg_cost: avgCost,
        cost_basis: costBasis,
        market_value: marketValue,
        unrealized_pnl: unrealizedPnl,
        unrealized_pct: unrealizedPct,
        dividends: round(pos.dividends, 2),
        realized_pnl: round(pos.realized_pnl, 2),
        txn_count: pos.txn_count,
        last_trade_date: pos.last_trade_date
      });
    }

    positions.sort((a, b) => {
      const va = a.market_value ?? a.cost_basis ?? 0;
      const vb = b.market_value ?? b.cost_basis ?? 0;
      return vb - va || a.name.localeCompare(b.name, 'de');
    });

    const totalUnrealizedPnl = round(pricedMarketValue - pricedCost, 2);
    const totalUnrealizedPct = pricedCost > 0.005 ? round((totalUnrealizedPnl / pricedCost) * 100, 2) : null;

    return {
      positions,
      totals: {
        cost_basis: round(totalCost, 2),
        market_value: round(totalMarketValue, 2),
        unrealized_pnl: totalUnrealizedPnl,
        unrealized_pct: totalUnrealizedPct,
        dividends: round(totalDividends, 2),
        active_count: positions.filter(p => p.shares > 1e-6).length,
        missing_price_count: missingPriceCount
      }
    };
  }

  /**
   * Ermittelt einen passenden Hauptbuch-Buchungsvorschlag für eine Depot-Transaktion.
   * Leitplanken: 1100 niemals direkt bebuchen, 1120 = Depotkonto, 1010 = DKB Giro, 1110 = TR Verrechnung.
   */
  function suggestJournalEntry(txn, accounts = []) {
    const activeIds = new Set(
      (accounts || []).filter(a => a && a.is_active !== false).map(a => String(a.id))
    );
    const findAccount = (preferredId, fallbackMatcher) => {
      if (activeIds.has(preferredId) && preferredId !== '1100') return preferredId;
      if (fallbackMatcher) {
        const hit = (accounts || []).find(a =>
          a && a.is_active !== false && String(a.id) !== '1100' && fallbackMatcher(a)
        );
        if (hit) return String(hit.id);
      }
      return preferredId;
    };

    const type = String(txn?.txn_type || 'buy');
    const broker = String(txn?.broker || 'DKB');
    const amount = round(Math.abs(Number(txn?.total_amount || 0)), 2);
    const cashAcc = broker === 'Trade Republic'
      ? findAccount('1110', a => /^111\d$/.test(String(a.id)) || /trade\s*republic/i.test(String(a.name || '')))
      : findAccount('1010', a => /dkb.*giro/i.test(String(a.name || '')));
    const depotAcc = findAccount('1120', a => String(a.id) !== '1100' && /depot|wertpapier/i.test(String(a.name || '')));
    const incomeAcc = findAccount('3100', a => String(a.account_class || '') === 'income' && /kapital|dividende|zins|ausschütt|ertrag/i.test(String(a.name || '')));

    const label = `${TXN_TYPES[type] || type} ${txn?.name || txn?.isin || ''}`.trim();

    if (amount <= 0) {
      return {
        canBook: false,
        doc_type: type.startsWith('transfer_') ? 'UM' : 'BK',
        reason: 'Betrag ist 0,00 € (z. B. reiner Depotübertrag ohne Cashflow).',
        items: []
      };
    }

    if (type === 'buy') {
      return {
        canBook: true,
        doc_type: 'BK',
        description: `${label} (${txn?.isin || ''})`.trim(),
        debit: depotAcc,
        credit: cashAcc,
        amount,
        items: [
          { account_id: depotAcc, amount: amount, memo: label },
          { account_id: cashAcc, amount: -amount, memo: label }
        ]
      };
    }

    if (type === 'sell') {
      return {
        canBook: true,
        doc_type: 'BK',
        description: `${label} (${txn?.isin || ''})`.trim(),
        debit: cashAcc,
        credit: depotAcc,
        amount,
        items: [
          { account_id: cashAcc, amount: amount, memo: label },
          { account_id: depotAcc, amount: -amount, memo: label }
        ]
      };
    }

    if (type === 'dividend') {
      return {
        canBook: true,
        doc_type: 'BK',
        description: `${label} (${txn?.isin || ''})`.trim(),
        debit: cashAcc,
        credit: incomeAcc,
        amount,
        items: [
          { account_id: cashAcc, amount: amount, memo: label },
          { account_id: incomeAcc, amount: -amount, memo: label }
        ]
      };
    }

    if (type === 'transfer_in' || type === 'transfer_out') {
      return {
        canBook: false,
        doc_type: 'UM',
        description: `UM: ${label} (${txn?.isin || ''})`.trim(),
        reason: 'Depotübertrag (UM) – kein Bank-Cashflow; bei Bedarf manuell als Umbuchung (UM) erfassen.',
        items: []
      };
    }

    return { canBook: false, doc_type: 'BK', reason: 'Unbekannte Transaktionsart.', items: [] };
  }

  /**
   * Vergleicht Einstandswert-Summe im Nebenbuch mit dem Hauptbuch-Saldo (1120 Soll − Haben).
   */
  function reconcileWithLedger(costBasisTotal, ledgerBalance1120, tolerance = 0.05) {
    const sub = round(Number(costBasisTotal || 0), 2);
    const gl = round(Number(ledgerBalance1120 || 0), 2);
    const diff = round(sub - gl, 2);
    return {
      subledger: sub,
      ledger: gl,
      diff,
      matches: Math.abs(diff) <= tolerance
    };
  }

  return {
    TXN_TYPES,
    VALID_TXN_TYPES,
    VALID_BROKERS,
    round,
    parseNumber,
    normalizeApiPrice,
    parseDate,
    formatDeDate,
    txnDedupeKey,
    findDuplicateTxn,
    parseDkbPdfText,
    computePositions,
    suggestJournalEntry,
    reconcileWithLedger
  };
});
