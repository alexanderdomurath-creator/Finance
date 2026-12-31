// Ausführen: node test/portfolio.test.js
const assert = require('assert');
const P = require('../portfolio.js');

// 1. Deutsches & englisches Zahlenformat + API-Normalisierung
assert.strictEqual(P.parseNumber('1.234,56'), 1234.56);
assert.strictEqual(P.parseNumber('123,45 €'), 123.45);
assert.strictEqual(P.parseNumber('1,234.56'), 1234.56);
assert.strictEqual(P.parseNumber('1.000'), 1000);
assert.strictEqual(P.parseNumber('-49,90 EUR'), -49.9);
assert.strictEqual(P.parseNumber('49,90-'), -49.9);
assert.strictEqual(P.parseNumber(''), null);
assert.strictEqual(P.normalizeApiPrice('124.56'), 124.56);
assert.strictEqual(P.normalizeApiPrice(0), null);
assert.strictEqual(P.normalizeApiPrice(-5), null);
assert.strictEqual(P.normalizeApiPrice('abc'), null);

// 2. Datumsparsing
assert.strictEqual(P.parseDate('15.03.2026'), '2026-03-15');
assert.strictEqual(P.parseDate('5.1.26'), '2026-01-05');
assert.strictEqual(P.parseDate('2026-12-31'), '2026-12-31');
assert.strictEqual(P.formatDeDate('2026-12-31'), '31.12.2026');

// 3. DKB-Wertpapierabrechnung Kauf parsen
const buyText = `
Deutsche Kreditbank AG
Wertpapierabrechnung Kauf
Ausführungsdatum: 05.05.2026
Ordernummer: 123456789
Wertpapierbezeichnung: Vanguard FTSE All-World UCITS ETF
ISIN: IE00BK5BQT80
Stück 4,1234
Ausführungskurs 121,25 EUR
Kurswert 499,96 EUR
Provision 1,50 EUR
Ausmachender Betrag 501,46- EUR
`;
const buy = P.parseDkbPdfText(buyText, 'Kauf_VWCE.pdf');
assert.strictEqual(buy.txn_type, 'buy');
assert.strictEqual(buy.isin, 'IE00BK5BQT80');
assert.strictEqual(buy.name, 'Vanguard FTSE All-World UCITS ETF');
assert.strictEqual(buy.shares, 4.1234);
assert.strictEqual(buy.price_per_share, 121.25);
assert.strictEqual(buy.fees, 1.5);
assert.strictEqual(buy.total_amount, 501.46);
assert.strictEqual(buy.trade_date, '2026-05-05');
assert.strictEqual(buy.broker, 'DKB');

// 4. DKB Ausschüttung parsen
const divText = `
Deutsche Kreditbank AG
Ausschüttung
Wertpapierbezeichnung: Vanguard FTSE All-World UCITS ETF
ISIN: IE00BK5BQT80
Nominale Stück 10,00
Ausschüttung pro Stück 0,45 EUR
Zahlbarkeitstag 18.06.2026
Gutschrift 4,50 EUR
`;
const div = P.parseDkbPdfText(divText, 'Ausschuettung.pdf');
assert.strictEqual(div.txn_type, 'dividend');
assert.strictEqual(div.isin, 'IE00BK5BQT80');
assert.strictEqual(div.shares, 10);
assert.strictEqual(div.total_amount, 4.5);
assert.strictEqual(div.trade_date, '2026-06-18');

// 5. Dublettenprüfung
const existing = [buy];
assert.ok(P.findDuplicateTxn({ ...buy }, existing), 'Exakte Dublette muss erkannt werden');
assert.ok(P.findDuplicateTxn({ ...buy, total_amount: 501.47 }, existing), 'Rundungstoleranz ±0,01 €');
assert.strictEqual(P.findDuplicateTxn({ ...buy, trade_date: '2026-05-06' }, existing), null, 'Anderes Datum = keine Dublette');
assert.strictEqual(P.findDuplicateTxn({ ...buy, shares: 5.0 }, existing), null, 'Andere Stückzahl = keine Dublette');

// 6. Positions- & FIFO-Berechnung inkl. unrealisiertem G/V
const txns = [
  { isin: 'IE00BK5BQT80', name: 'VWCE', txn_type: 'buy', shares: 10, price_per_share: 100, fees: 0, total_amount: 1000, trade_date: '2026-01-01', broker: 'DKB' },
  { isin: 'IE00BK5BQT80', name: 'VWCE', txn_type: 'buy', shares: 10, price_per_share: 120, fees: 0, total_amount: 1200, trade_date: '2026-02-01', broker: 'DKB' },
  { isin: 'IE00BK5BQT80', name: 'VWCE', txn_type: 'sell', shares: 5, price_per_share: 130, fees: 0, total_amount: 650, trade_date: '2026-03-01', broker: 'DKB' },
  { isin: 'IE00BK5BQT80', name: 'VWCE', txn_type: 'dividend', shares: 15, price_per_share: 0.5, fees: 0, total_amount: 7.5, trade_date: '2026-04-01', broker: 'DKB' }
];
const meta = [
  { isin: 'IE00BK5BQT80', name: 'Vanguard FTSE All-World', ticker_symbol: 'VWCE.DE', current_price: 130, price_source: 'api', price_updated_at: '2026-12-31T00:00:00Z' }
];
const res = P.computePositions(txns, meta);
assert.strictEqual(res.positions.length, 1);
const pos = res.positions[0];
// FIFO: 5 aus Lot 1 (100€) verkauft -> verbleiben 5 @ 100 + 10 @ 120 = 1700€ Einstandswert
assert.strictEqual(pos.shares, 15);
assert.strictEqual(pos.cost_basis, 1700);
assert.strictEqual(pos.market_value, 1950);
assert.strictEqual(pos.unrealized_pnl, 250);
assert.strictEqual(pos.unrealized_pct, 14.71);
assert.strictEqual(pos.realized_pnl, 150);
assert.strictEqual(pos.dividends, 7.5);
assert.strictEqual(res.totals.cost_basis, 1700);
assert.strictEqual(res.totals.market_value, 1950);

// 7. Hauptbuch-Buchungsvorschläge (nie 1100!)
const accounts = [
  { id: '1010', name: 'DKB Giro', account_class: 'asset', is_active: true },
  { id: '1100', name: 'Wertpapiere & Verrechnung', account_class: 'asset', is_active: true },
  { id: '1110', name: 'Trade Republic Verrechnung', account_class: 'asset', is_active: true },
  { id: '1120', name: 'Depot', account_class: 'asset', is_active: true },
  { id: '3100', name: 'Kapitalerträge', account_class: 'income', is_active: true }
];
const sugBuy = P.suggestJournalEntry(buy, accounts);
assert.strictEqual(sugBuy.canBook, true);
assert.strictEqual(sugBuy.debit, '1120');
assert.strictEqual(sugBuy.credit, '1010');
assert.strictEqual(sugBuy.items[0].amount + sugBuy.items[1].amount, 0);

const sugDiv = P.suggestJournalEntry({ ...div, broker: 'Trade Republic' }, accounts);
assert.strictEqual(sugDiv.canBook, true);
assert.strictEqual(sugDiv.debit, '1110');
assert.strictEqual(sugDiv.credit, '3100');

const sugTrf = P.suggestJournalEntry({ txn_type: 'transfer_in', isin: 'IE00BK5BQT80', total_amount: 100 }, accounts);
assert.strictEqual(sugTrf.canBook, false);
assert.strictEqual(sugTrf.doc_type, 'UM');

// 8. Hauptbuch-Abgleich
assert.strictEqual(P.reconcileWithLedger(1700, 1700.02).matches, true);
assert.strictEqual(P.reconcileWithLedger(1700, 1500).matches, false);
assert.strictEqual(P.reconcileWithLedger(1700, 1500).diff, 200);

console.log('Alle Portfolio-Tests bestanden!');
