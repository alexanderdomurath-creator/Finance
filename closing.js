// Stash: DOM-freie Logik für Jahresabschluss, ARAP-Abgrenzung, Saldovortrag (SV) & Periodensperren.
// Funktioniert im Browser (window.FinClosing) und in Node-Tests (require('./closing.js')).
(function (root) {
  'use strict';

  const SUMMARY_ACCOUNTS = new Set([
    '1000', '1100', '1300', '1500',
    '2000', '2100',
    '4300', '4400', '4500', '4600', '4700',
    '4990'
  ]);
  const EQUITY_SUMMARY_ACCOUNT = '2000';
  const CARRYFORWARD_ACCOUNT = '2010';
  const ARAP_ACCOUNT = '1330';
  const ACCRUED_LIABILITY_ACCOUNT = '2120';
  const SV_SOURCE = 'year_end_closing';

  const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

  function classify(acc) {
    const id = String(acc?.id || '');
    if (id === '2000' || id === '2010' || /eigenkapital|eröffnungsbilanz|ergebnisvortrag/i.test(String(acc?.name || ''))) {
      return 'equity';
    }
    const c = String(acc?.account_class || '').toLowerCase();
    if (/income|revenue|ertrag|erlös/.test(c)) return 'income';
    if (/expense|aufwand/.test(c)) return 'expense';
    if (/liab|passiv|verbindl/.test(c)) return 'liability';
    if (/asset|aktiv|vermög/.test(c)) return 'asset';
    if (/equity|eigenkap/.test(c)) return 'equity';
    const d = id[0];
    if (d === '1') return 'asset';
    if (d === '2') return 'liability';
    if (d === '3') return 'income';
    if (d >= '4' && d <= '9') return 'expense';
    return 'other';
  }

  function buildSummaryAccountSet(accounts) {
    const set = new Set(SUMMARY_ACCOUNTS);
    for (const a of accounts || []) {
      if (a && a.parent_id) set.add(String(a.parent_id));
    }
    return set;
  }

  function isSummaryAccount(accountId, accounts = []) {
    const id = String(accountId || '');
    if (!id) return false;
    return buildSummaryAccountSet(accounts).has(id);
  }

  function isLiveDoc(doc) {
    return Boolean(doc && doc.status !== 'reversed' && !doc.reversed_by_doc_id);
  }

  function isClosingDoc(doc) {
    if (!doc) return false;
    if (doc.source === SV_SOURCE) return true;
    if (String(doc.doc_type || '').toUpperCase() === 'SV') return true;
    if (String(doc.raw_hash || '').startsWith('sv:')) return true;
    return false;
  }

  /**
   * Liefert das bebuchbare Ergebnisvortragskonto unter 2000 (bevorzugt 2010).
   * Gibt niemals das Sammelkonto 2000 zurück.
   */
  function resolveCarryforwardAccount(accounts = []) {
    const summarySet = buildSummaryAccountSet(accounts);
    const active = (accounts || []).filter(a => a && a.is_active !== false);
    const acc2010 = active.find(a => String(a.id) === CARRYFORWARD_ACCOUNT && !summarySet.has(String(a.id)));
    if (acc2010) return acc2010;
    const child = active.find(a =>
      String(a.parent_id || '') === EQUITY_SUMMARY_ACCOUNT &&
      !summarySet.has(String(a.id)) &&
      classify(a) === 'equity'
    );
    return child || null;
  }

  /**
   * Berechnet die operative GuV eines Geschäftsjahres (ohne Stornos und ohne SV-Abschlussbelege).
   */
  function computeAnnualPnL(docs, accounts, year) {
    const y = String(year || '').slice(0, 4);
    const from = `${y}-01-01`;
    const to = `${y}-12-31`;
    const accMap = new Map((accounts || []).map(a => [String(a.id), a]));
    const totals = new Map();

    for (const d of docs || []) {
      if (!isLiveDoc(d) || isClosingDoc(d)) continue;
      if (!d.posting_date || d.posting_date < from || d.posting_date > to) continue;
      for (const it of d.fin_document_items || []) {
        const id = String(it.account_id || '');
        const acc = accMap.get(id) || { id, name: id };
        const cls = classify(acc);
        if (cls !== 'income' && cls !== 'expense') continue;
        const amt = Number(it.amount) || 0;
        const cur = totals.get(id) || {
          id,
          name: acc.name || id,
          cls,
          rawBalance: 0,
          count: 0
        };
        cur.rawBalance = r2(cur.rawBalance + amt);
        cur.count++;
        totals.set(id, cur);
      }
    }

    const incomeRows = [];
    const expenseRows = [];
    for (const row of totals.values()) {
      if (Math.abs(row.rawBalance) < 0.005) continue;
      if (row.cls === 'income') {
        incomeRows.push({ ...row, displayAmount: r2(-row.rawBalance) });
      } else {
        expenseRows.push({ ...row, displayAmount: r2(row.rawBalance) });
      }
    }

    incomeRows.sort((a, b) => a.id.localeCompare(b.id));
    expenseRows.sort((a, b) => a.id.localeCompare(b.id));

    const incomeTotal = r2(incomeRows.reduce((s, r) => s + r.displayAmount, 0));
    const expenseTotal = r2(expenseRows.reduce((s, r) => s + r.displayAmount, 0));
    const netResult = r2(incomeTotal - expenseTotal);

    return {
      year: y,
      from,
      to,
      incomeRows,
      expenseRows,
      incomeTotal,
      expenseTotal,
      netResult
    };
  }

  /**
   * Erzeugt genau einen gebündelten, ausgeglichenen Saldovortragsbeleg (Belegtyp SV) zum 31.12.YYYY.
   * Alle GuV-Konten (3xxx/4xxx) werden auf 0,00 € abgeschlossen; der Gesamtsaldo geht auf 2010.
   */
  function buildSaldovortragDocument({ docs, accounts, year, carryforwardAccountId = null }) {
    const y = String(year || '').slice(0, 4);
    if (!/^\d{4}$/.test(y)) throw new Error('Ungültiges Geschäftsjahr für Saldovortrag.');

    const resolvedAcc = carryforwardAccountId
      ? (accounts || []).find(a => String(a.id) === String(carryforwardAccountId)) || { id: String(carryforwardAccountId), name: 'Ergebnisvortrag' }
      : resolveCarryforwardAccount(accounts);

    if (!resolvedAcc || !resolvedAcc.id) {
      throw new Error('Kein bebuchbares Ergebnisvortragskonto (z. B. 2010 unter 2000) gefunden. Bitte Migration supabase/year-end-closing.sql ausführen.');
    }

    const targetId = String(resolvedAcc.id);
    if (targetId === EQUITY_SUMMARY_ACCOUNT || isSummaryAccount(targetId, accounts)) {
      throw new Error(`Konto ${targetId} ist ein Sammelkonto und darf nicht direkt bebucht werden.`);
    }

    const pnl = computeAnnualPnL(docs, accounts, y);
    const items = [];
    let pnlSum = 0;

    for (const row of [...pnl.incomeRows, ...pnl.expenseRows]) {
      const closingAmt = r2(-row.rawBalance);
      if (Math.abs(closingAmt) < 0.005) continue;
      items.push({
        account_id: row.id,
        account_name: row.name,
        amount: closingAmt,
        description: `SV ${y}: Abschluss ${row.id} ${row.name}`
      });
      pnlSum = r2(pnlSum + closingAmt);
    }

    if (items.length === 0) {
      return {
        year: y,
        postingDate: `${y}-12-31`,
        docDate: `${y}-12-31`,
        rawHash: `sv:${y}`,
        belnr: `SV-${y}-001`,
        docType: 'SV',
        source: SV_SOURCE,
        carryforwardAccountId: targetId,
        carryforwardAccountName: resolvedAcc.name || targetId,
        pnl,
        items: [],
        debitTotal: 0,
        creditTotal: 0,
        balanceDiff: 0,
        totalAmount: 0
      };
    }

    const carryAmt = r2(-pnlSum); // Jahresüberschuss (>0) -> Haben (-netResult) auf 2010
    if (Math.abs(carryAmt) >= 0.005) {
      items.push({
        account_id: targetId,
        account_name: resolvedAcc.name || 'Ergebnisvortrag',
        amount: carryAmt,
        description: pnl.netResult >= 0
          ? `SV ${y}: Jahresüberschuss auf ${targetId}`
          : `SV ${y}: Jahresfehlbetrag auf ${targetId}`
      });
    }

    const debitTotal = r2(items.filter(i => i.amount > 0).reduce((s, i) => s + i.amount, 0));
    const creditTotal = r2(items.filter(i => i.amount < 0).reduce((s, i) => s + Math.abs(i.amount), 0));
    const balanceDiff = r2(debitTotal - creditTotal);

    return {
      year: y,
      postingDate: `${y}-12-31`,
      docDate: `${y}-12-31`,
      rawHash: `sv:${y}`,
      belnr: `SV-${y}-001`,
      docType: 'SV',
      source: SV_SOURCE,
      carryforwardAccountId: targetId,
      carryforwardAccountName: resolvedAcc.name || targetId,
      pnl,
      items,
      debitTotal,
      creditTotal,
      balanceDiff,
      totalAmount: debitTotal
    };
  }

  /**
   * Ermittelt offene ARAP-Posten (Konto 1330) bis einschließlich 31.12.YYYY.
   */
  function computeOpenArapItems(docs, year) {
    const y = String(year || '').slice(0, 4);
    const cutoff = `${y}-12-31`;
    const items = [];
    let totalBalance = 0;

    for (const d of docs || []) {
      if (!isLiveDoc(d)) continue;
      if (d.posting_date && d.posting_date > cutoff) continue;
      for (const it of d.fin_document_items || []) {
        if (String(it.account_id || '') !== ARAP_ACCOUNT) continue;
        const amt = Number(it.amount) || 0;
        totalBalance = r2(totalBalance + amt);
        if (amt > 0.005) {
          items.push({
            document_id: d.id,
            item_id: it.id || null,
            posting_date: d.posting_date,
            merchant_name: d.fin_merchants?.name || d.merchant_name || 'ARAP-Posten',
            description: it.description || d.notes || 'Aktive Rechnungsabgrenzung',
            amount: r2(amt)
          });
        }
      }
    }

    items.sort((a, b) => String(a.posting_date).localeCompare(String(b.posting_date)));
    return {
      year: y,
      totalBalance: r2(totalBalance),
      items
    };
  }

  /**
   * Erzeugt die Buchungszeilen für eine anteilige ARAP-Auflösung (Soll 4xxx an Haben 1330).
   */
  function buildArapReleaseItems({ targetExpenseAccountId, amount, description, targetDate, accounts = [] }) {
    const target = String(targetExpenseAccountId || '').trim();
    const amt = r2(Number(amount));
    if (!target) throw new Error('Bitte ein Aufwandskonto (4xxx) für die ARAP-Auflösung wählen.');
    if (isSummaryAccount(target, accounts)) throw new Error(`Konto ${target} ist ein Sammelkonto und darf nicht bebucht werden.`);
    if (!Number.isFinite(amt) || amt <= 0) throw new Error('Der Auflösungsbetrag muss größer als 0,00 € sein.');
    const desc = String(description || `ARAP-Auflösung (${targetDate || 'Folgeperiode'})`).trim();
    return [
      { account_id: target, amount: amt, description: desc },
      { account_id: ARAP_ACCOUNT, amount: r2(-amt), description: desc }
    ];
  }

  /**
   * Prüft gegen eine Liste von fiscal_periods-Zeilen, ob ein Buchungsdatum gesperrt ist.
   */
  function isPeriodLocked(postingDate, fiscalPeriods = []) {
    const d = String(postingDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return { locked: false, period: null, reason: null };
    const ym = d.slice(0, 7);
    const y = d.slice(0, 4);

    for (const fp of fiscalPeriods || []) {
      if (!fp || fp.status !== 'closed') continue;
      if (fp.period === y) {
        return {
          locked: true,
          period: y,
          reason: `Geschäftsjahr ${y} ist abgeschlossen und gesperrt.`
        };
      }
      if (fp.period === ym) {
        return {
          locked: true,
          period: ym,
          reason: `Periode ${ym} ist abgeschlossen und gesperrt.`
        };
      }
    }
    return { locked: false, period: null, reason: null };
  }

  const api = {
    SUMMARY_ACCOUNTS,
    EQUITY_SUMMARY_ACCOUNT,
    CARRYFORWARD_ACCOUNT,
    ARAP_ACCOUNT,
    ACCRUED_LIABILITY_ACCOUNT,
    SV_SOURCE,
    isSummaryAccount,
    buildSummaryAccountSet,
    isClosingDoc,
    resolveCarryforwardAccount,
    computeAnnualPnL,
    buildSaldovortragDocument,
    computeOpenArapItems,
    buildArapReleaseItems,
    isPeriodLocked
  };

  root.FinClosing = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);