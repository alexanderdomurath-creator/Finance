// importer.js – CSV-Parser & Hauptbuch-Belegbuchung
import { callWithRetry, diag } from './ledger.js?v=20261231-012';

export const HASH_CHUNK_SIZE = 200;

export const TR_ACCOUNTS = {
  CASH: '1030',
  DEPOT: '1110',
  DELIVERY_COUNTER: '1120'
};

export function formatTrFeeTaxNote(fee, tax) {
  const fmt = (v) => Number(v).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  const parts = [];
  if (Number.isFinite(fee) && Math.abs(fee) > 0.004) parts.push(`Gebühr ${fmt(Math.abs(fee))}`);
  if (Number.isFinite(tax) && Math.abs(tax) > 0.004) parts.push(`Steuer ${fmt(Math.abs(tax))}`);
  return parts.join(' · ');
}

export function resolveTrRouting({ category, type, amount, hasAsset = false }) {
  const cat = String(category || '').trim().toUpperCase();
  const typ = String(type || '').trim().toUpperCase();
  const isBuyOrSell = /^(BUY|SELL|SAVINGS_PLAN|SAVINGS PLAN|TRADE)$/i.test(typ);

  if (cat === 'TRADING' || (!cat && isBuyOrSell && hasAsset)) {
    return {
      category: 'TRADING',
      bookingKind: 'trading',
      targetBankAccountId: TR_ACCOUNTS.CASH,
      counterAccountId: TR_ACCOUNTS.DEPOT,
      isTransfer: true,
      requiresReview: false,
      routeLabel: amount < 0
        ? `${TR_ACCOUNTS.CASH} → ${TR_ACCOUNTS.DEPOT}`
        : `${TR_ACCOUNTS.DEPOT} → ${TR_ACCOUNTS.CASH}`
    };
  }

  if (cat === 'DELIVERY') {
    return {
      category: 'DELIVERY',
      bookingKind: 'delivery',
      targetBankAccountId: TR_ACCOUNTS.DEPOT,
      counterAccountId: TR_ACCOUNTS.DELIVERY_COUNTER,
      isTransfer: true,
      requiresReview: true,
      routeLabel: amount < 0
        ? `${TR_ACCOUNTS.DEPOT} → ${TR_ACCOUNTS.DELIVERY_COUNTER}`
        : `${TR_ACCOUNTS.DELIVERY_COUNTER} → ${TR_ACCOUNTS.DEPOT}`
    };
  }

  return {
    category: cat || 'CASH',
    bookingKind: 'cash',
    targetBankAccountId: TR_ACCOUNTS.CASH,
    counterAccountId: null,
    isTransfer: false,
    requiresReview: false,
    routeLabel: TR_ACCOUNTS.CASH
  };
}

export const BANK_PROFILES = {
  dkb_giro: {
    label: 'DKB Girokonto',
    accountId: '1010',
    delimiter: ';',
    headerKeys: ['Buchungsdatum', 'Betrag (€)'],
    skipRows: 4, // Fallback, falls keine Kopfzeile automatisch erkannt wird
    mapRow: (row) => {
      if (/vorgemerkt/i.test(row['Status'] || '')) return null;
      const amount = parseGermanFloat(row['Betrag (€)'] || row['Betrag']);
      const cp = amount < 0
        ? (row['Zahlungsempfänger*in'] || row['Auftraggeber / Begünstigter'] || '')
        : (row['Zahlungspflichtige*r'] || row['Zahlungsempfänger*in'] || row['Auftraggeber / Begünstigter'] || '');
      const refHint = normalizeHashText(
        row['Kundenreferenz'] || row['Kundenreferenz (End-to-End)'] || row['Mandatsreferenz'] || ''
      );
      return {
        docDate: parseGermanDate(row['Wertstellung'] || row['Belegdatum'] || row['Buchungsdatum']),
        postingDate: parseGermanDate(row['Buchungsdatum']),
        amount,
        counterparty: cp.trim(),
        counterpartyIban: (row['IBAN'] || row['Kontonummer / IBAN'] || '').trim(),
        rawPurpose: String(row['Verwendungszweck'] || ''),
        purpose: sanitizePurpose(row['Verwendungszweck'] || ''),
        ...(refHint ? { refHint } : {})
      };
    }
  },
  dkb_visa: {
    label: 'DKB Visa-Kreditkarte',
    accountId: '2110',
    delimiter: ';',
    headerKeys: ['Belegdatum', 'Beschreibung'],
    skipRows: 4,
    mapRow: (row) => {
      if (/vorgemerkt/i.test(row['Status'] || '')) return null;
      return {
        docDate: parseGermanDate(row['Belegdatum']),
        postingDate: parseGermanDate(row['Wertstellung'] || row['Belegdatum']),
        amount: parseGermanFloat(row['Betrag (€)'] || row['Betrag']),
        counterparty: (row['Beschreibung'] || row['Umsatzbeschreibung'] || '').trim(),
        purpose: sanitizePurpose(row['Beschreibung'] || '')
      };
    }
  },
  tr_csv: {
    label: 'Trade Republic (CSV)',
    accountId: TR_ACCOUNTS.CASH,
    multiAccount: true,
    delimiter: ',',
    headerKeys: ['Date', 'Amount'],
    altHeaderKeys: ['date', 'amount'],
    skipRows: 0,
    mapRow: (row) => {
      const rawDate = row['Date'] || row['date'] || row['datetime'] || '';
      const rawAmount = row['Amount'] ?? row['amount'] ?? '';
      const amount = typeof rawAmount === 'number' ? rawAmount : parseLocaleFloat(String(rawAmount));
      const title = (row['Title'] || row['name'] || '').trim();
      const note = (row['Note'] || row['description'] || '').trim();
      const type = (row['Type'] || row['type'] || '').trim();
      const category = (row['Category'] || row['category'] || '').trim().toUpperCase();
      const hasAsset = Boolean((row['symbol'] || row['Symbol'] || row['asset_class'] || row['shares'] || '').trim());
      const rawFee = row['fee'] ?? row['Fee'] ?? row['Gebühr'] ?? '';
      const rawTax = row['tax'] ?? row['Tax'] ?? row['Steuer'] ?? '';
      const fee = Math.abs(parseLocaleFloat(String(rawFee)) || 0);
      const tax = Math.abs(parseLocaleFloat(String(rawTax)) || 0);
      const txId = (row['transaction_id'] || row['Transaction ID'] || '').trim();

      const routing = resolveTrRouting({ category, type, amount, hasAsset });
      const isTrOwn = routing.isTransfer || hasAsset ||
        /^(INTEREST|DIVIDEND|BUY|SELL|SAVINGS_PLAN|SAVINGS PLAN|TRADE|TAX|FEE|CASHBACK|SAVEBACK|ROUND_UP|REWARD|BONUS|STOCKPERK)/i.test(type);
      const counterparty = !isTrOwn && title ? title : 'Trade Republic';
      const detail = note || type;
      const feeTaxNote = formatTrFeeTaxNote(fee, tax);
      const purposeParts = isTrOwn && title && title.toLowerCase() !== detail.toLowerCase()
        ? [title, detail]
        : [detail || title];
      if (routing.bookingKind === 'delivery' && !purposeParts.some(p => /depot|übertrag|delivery/i.test(p))) {
        purposeParts.unshift('Depotübertrag');
      }
      if (feeTaxNote) purposeParts.push(feeTaxNote);

      return {
        docDate: parseGermanDate(rawDate),
        postingDate: parseGermanDate(rawDate),
        amount,
        counterparty,
        purpose: sanitizePurpose(purposeParts.filter(Boolean).join(' · ')),
        ref: txId ? `tr:${txId}` : null,
        category: routing.category,
        type,
        bookingKind: routing.bookingKind,
        targetBankAccountId: routing.targetBankAccountId,
        counterAccountId: routing.counterAccountId,
        isTransfer: routing.isTransfer,
        requiresReview: routing.requiresReview,
        routeLabel: routing.routeLabel,
        ...(fee > 0.004 ? { fee } : {}),
        ...(tax > 0.004 ? { tax } : {})
      };
    }
  },
  paypal_csv: {
    label: 'PayPal (Aktivitätsbericht CSV)',
    accountId: '1120',
    delimiter: ',',
    headerKeys: ['Transaktionscode', 'Brutto'],
    altHeaderKeys: ['Transaction ID', 'Gross'],
    skipRows: 0,
    mapRow: (row) => {
      const pick = (...keys) => {
        for (const k of keys) if (row[k] != null && String(row[k]).trim() !== '') return String(row[k]).trim();
        return '';
      };
      const status = pick('Status');
      if (status && !/abgeschlossen|completed|gebucht|cleared/i.test(status)) return null;
      const cur = pick('Währung', 'Currency');
      if (cur && cur !== 'EUR') return null;
      const impact = pick('Auswirkung auf Guthaben', 'Balance Impact');
      if (impact && /keine|memo/i.test(impact)) return null;
      const type = pick('Typ', 'Type');
      if (/autorisierung|authorization|einbehalt|\bhold\b|freigabe|release|einkaufswagen-artikel|shopping cart item/i.test(type)) return null;

      const rawDate = pick('Datum', 'Date');
      const rawAmount = pick('Netto', 'Net', 'Brutto', 'Gross');
      const amount = parseLocaleFloat(rawAmount);
      const name = pick('Name');
      const detail = pick('Artikelbezeichnung', 'Item Title', 'Betreff', 'Subject', 'Hinweis', 'Note');
      const code = pick('Transaktionscode', 'Transaction ID');
      return {
        docDate: parseGermanDate(rawDate),
        postingDate: parseGermanDate(rawDate),
        amount,
        counterparty: (name || type || 'PayPal').trim(),
        purpose: sanitizePurpose([detail, type].filter(Boolean).join(' · ')),
        ref: code ? `pp:${code}` : null
      };
    }
  }
};

export function detectBankProfileFromText(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).slice(0, 30);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes('Buchungsdatum') && (line.includes('Zahlungsempfänger') || line.includes('Auftraggeber'))) {
      return { profileKey: 'dkb_giro', headerLineIndex: i, delimiter: ';' };
    }
    if (line.includes('Belegdatum') && line.includes('Beschreibung')) {
      return { profileKey: 'dkb_visa', headerLineIndex: i, delimiter: ';' };
    }
    if ((line.includes('Transaktionscode') || line.includes('Transaction ID')) &&
        (line.includes('Brutto') || line.includes('Gross') || line.includes('Netto') || line.includes('Net'))) {
      return { profileKey: 'paypal_csv', headerLineIndex: i, delimiter: line.includes(';') ? ';' : ',' };
    }
    if ((/\bDate\b/.test(line) && /\bAmount\b/.test(line)) || (/\bdate\b/.test(line) && /\bamount\b/.test(line))) {
      return { profileKey: 'tr_csv', headerLineIndex: i, delimiter: line.includes(';') ? ';' : ',' };
    }
  }
  return null;
}

export class BankImporter {
  constructor(supabase, ledgerService) {
    this.sb = supabase;
    this.ledger = ledgerService;
  }

  /**
   * Vorschau ohne DB-Schreibzugriff
   */
  async previewCsvFile(file, forcedProfileKey = '') {
    const rawText = (await decodeFileSmart(file)).replace(/^\uFEFF/, '');
    const detected = detectBankProfileFromText(rawText);
    const profileKey = forcedProfileKey || detected?.profileKey;
    const profile = BANK_PROFILES[profileKey];
    if (!profile) throw new Error('CSV-Format nicht erkannt – bitte Bankprofil manuell wählen.');

    const skip = detected && (!forcedProfileKey || detected.profileKey === forcedProfileKey)
      ? detected.headerLineIndex
      : profile.skipRows;
    const delimiter = detected?.delimiter || profile.delimiter;
    const cleanedText = rawText.split(/\r?\n/).slice(skip).join('\n');

    const parsed = Papa.parse(cleanedText, {
      header: true,
      delimiter,
      skipEmptyLines: true
    });

    const rows = [];
    let ignoredZero = 0;
    let skippedInvalid = 0;

    for (const rawRow of parsed.data) {
      const tx = profile.mapRow(rawRow);
      if (!tx || !tx.postingDate || isNaN(tx.amount)) {
        skippedInvalid++;
        continue;
      }
      if (tx.amount === 0) {
        ignoredZero++;
        continue;
      }
      rows.push(tx);
    }

    return { profileKey, profile, rows, ignoredZero, skippedInvalid };
  }

  /**
   * Hauptfunktion: CSV einlesen, vorhandene Hashes & Händler vorab abgleichen,
   * gegen 1900-Bons prüfen und parallelisiert mit Timeout-Schutz buchen.
   */
  async importCsvFile(file, profileKey, { bankAccountId, previewData, signal, onProgress, skipIndices, previewDedupeDone = false, invoiceMatches = null, emberMatches = null, counterAccountOverrides = null } = {}) {
    const skipSet = skipIndices instanceof Set ? skipIndices : new Set(Array.isArray(skipIndices) ? skipIndices : []);
    const overrideMap = counterAccountOverrides instanceof Map
      ? counterAccountOverrides
      : new Map(Object.entries(counterAccountOverrides || {}).map(([k, v]) => [Number(k), String(v || '').trim()]));
    const hasExplicitInvMap = invoiceMatches !== null && invoiceMatches !== undefined;
    const invMatchMap = invoiceMatches instanceof Map
      ? invoiceMatches
      : new Map(Object.entries(invoiceMatches || {}).map(([k, v]) => [Number(k), v]));
    const hasExplicitEmberMap = emberMatches !== null && emberMatches !== undefined;
    const emberMatchMap = emberMatches instanceof Map
      ? emberMatches
      : new Map(Object.entries(emberMatches || {}).map(([k, v]) => [Number(k), v]));
    const emit = (payload) => { if (onProgress) onProgress(payload); };
    const notifyRetry = (attempt, err) => emit({
      phase: 'retry',
      message: `Verbindung langsam – Wiederholung #${attempt} (${err.message || err})…`
    });

    emit({ phase: 'parse', message: 'Lese und prüfe CSV-Umsätze…', done: 0, total: 0 });
    const preview = previewData || await this.previewCsvFile(file, profileKey);
    const targetBankAccountId = bankAccountId || preview.profile.accountId;

    if (typeof this.ledger.clearMerchantCache === 'function') {
      this.ledger.clearMerchantCache();
    }

    const stats = {
      booked: 0,
      autoCategorized: 0,
      unassigned4990: 0,
      clearedEmber: 0,
      clearedEmberCoOpen: 0,
      clearedEmberCoOpenDocs: [],
      clearedInvoices: 0,
      carbonBooked: 0,
      skippedDuplicates: 0,
      errors: 0,
      errorItems: [],
      ignoredZero: preview.ignoredZero,
      skippedInvalid: preview.skippedInvalid,
      openEmberCandidates: 0,
      openInvoiceCandidates: 0,
      aborted: false,
      total: preview.rows.length
    };

    if (!preview.rows.length) {
      emit({ phase: 'done', done: 0, total: 0, stats: { ...stats } });
      return stats;
    }

    // 1. Alle raw_hashes vorab im Speicher berechnen
    const prepared = await this.prepareRows(preview.rows, targetBankAccountId);

    // 2. Alle unabhängigen Vorab-Abfragen parallel ausführen:
    //    - Duplikat-Vorabprüfung (raw_hash / import_hash)
    //    - Offene Ember-Bons (1900) + Clearing-Verknüpfungen
    //    - Händlerregeln + Abgeschlossene Kontierungsobjekte + Stichwortregeln
    //    - CO2e-Kontext (optional)
    emit({
      phase: 'dedupe',
      message: 'Prüfe Duplikate & lade offene Posten (2120/1900), Händler- und Stichwortregeln parallel…',
      done: 0,
      total: stats.total,
      stats: { ...stats }
    });
    const hasSplitMerchantContext = typeof this.ledger.preloadMerchantContext === 'function';
    const [existingHashes, openEmberDocs, openInvoices] = await Promise.all([
      this.fetchExistingHashes(prepared, notifyRetry),
      this.fetchOpenEmberReceipts(notifyRetry),
      hasExplicitInvMap ? Promise.resolve([]) : this.fetchOpenInvoices(notifyRetry),
      hasSplitMerchantContext ? this.ledger.preloadMerchantContext(notifyRetry) : Promise.resolve(),
      typeof this.ledger.preloadCarbonContext === 'function' ? this.ledger.preloadCarbonContext() : Promise.resolve()
    ]);
    stats.openEmberCandidates = openEmberDocs.length;
    stats.openInvoiceCandidates = openInvoices.length;

    // 2b. Inhaltliche Dublettenprüfung (Fallback, falls Vorschau-Check noch nicht abgeschlossen war)
    if (!previewDedupeDone) {
      const remaining = prepared.filter(p => !existingHashes.has(p.rawHash) && !skipSet.has(p.idx));
      if (remaining.length && window.FinParse?.findImportDuplicates) {
        emit({ phase: 'dedupe', message: 'Prüfe inhaltliche Dubletten im Hauptbuch…', done: 0, total: stats.total, stats: { ...stats } });
        const pot = await this.findContentDuplicates(remaining, targetBankAccountId, notifyRetry);
        for (const m of pot) skipSet.add(m.idx);
      }
    }

    // 3. Neue Händler für nicht-doppelte Zeilen vorab in Batches anlegen (ohne reine Umbuchungen)
    const newMerchantNames = prepared
      .filter(p => !existingHashes.has(p.rawHash) && !p.tx.isTransfer)
      .map(p => p.tx.counterparty);
    if (newMerchantNames.length && typeof this.ledger.preloadMerchants === 'function') {
      await this.ledger.preloadMerchants(newMerchantNames, notifyRetry, { skipContext: hasSplitMerchantContext });
    }

    emit({
      phase: 'booking',
      message: `Starte Verbuchung von ${stats.total} Umsätzen…`,
      done: 0,
      total: stats.total,
      stats: { ...stats }
    });

    // 4. Verbuchung mit kontrollierter Parallelität (4 Worker)
    // Synchroner Cursor + synchrones Reservieren von openEmberDocs verhindert Race-Conditions.
    let cursor = 0;
    let completed = 0;
    const CONCURRENCY = 4;

    const worker = async () => {
      while (cursor < prepared.length) {
        if (signal?.aborted) {
          stats.aborted = true;
          return;
        }
        const entry = prepared[cursor++];
        const { idx, tx, rawHash } = entry;

        // Vorab bekannter Hash oder vom Nutzer als Dublette markiert -> 0 ms lokaler Skip ohne RPC!
        if (existingHashes.has(rawHash) || skipSet.has(idx)) {
          stats.skippedDuplicates++;
          completed++;
          emit({
            phase: 'booking',
            done: completed,
            total: stats.total,
            stats: { ...stats },
            item: {
              index: idx + 1,
              postingDate: tx.postingDate,
              counterparty: tx.counterparty || 'Buchung',
              purpose: tx.purpose || '',
              amount: tx.amount,
              outcome: 'duplicate',
              targetAccount: '–'
            }
          });
          continue;
        }

        const rowBankAccountId = tx.targetBankAccountId || targetBankAccountId;
        const rowCounterOverride = overrideMap.get(idx);
        const rowCounterAccountId = rowCounterOverride || tx.counterAccountId || null;
        const isPresetTransfer = Boolean(tx.isTransfer && rowCounterAccountId);

        // Strikter Vorrang: ZUERST offene Posten (Sonstige Verbindlichkeiten / fin_invoices) prüfen,
        // bevor Ember-Bons oder Auto-Kategorisierungsregeln (z. B. "Apotheke" -> 4630) greifen.
        // Reine Depot-/Cash-Umbuchungen (TRADING / DELIVERY) werden nie mit Rechnungen oder Bons verrechnet.
        let confirmedInvMatch = !isPresetTransfer && tx.amount < 0 ? invMatchMap.get(idx) : null;
        let reservedInvoice = null;
        if (!isPresetTransfer && !confirmedInvMatch && !hasExplicitInvMap && tx.amount < 0 && openInvoices.length && globalThis.FinInvoices?.matchCsvRowToInvoices) {
          const autoMatch = globalThis.FinInvoices.matchCsvRowToInvoices(tx, openInvoices);
          if (autoMatch?.tier === 'strong' && autoMatch.preselect && autoMatch.best?.invoice) {
            const matchedInv = autoMatch.best.invoice;
            const invIdx = openInvoices.indexOf(matchedInv);
            if (invIdx > -1) openInvoices.splice(invIdx, 1);
            reservedInvoice = matchedInv;
            confirmedInvMatch = {
              invoice: matchedInv,
              score: autoMatch.best.score ?? null,
              breakdown: autoMatch.best.breakdown ?? null
            };
          }
        }
        const confirmedEmber = !isPresetTransfer && tx.amount < 0 ? emberMatchMap.get(idx) : null;

        // Synchron in JS reservieren, damit kein zweiter Worker denselben Bon greift
        let matchedReceipts = [];
        let emberMatchSource = 'auto_import';
        let emberDiffAccountId = null;
        if (!isPresetTransfer && !confirmedInvMatch && tx.amount < 0 && openEmberDocs.length) {
          if (confirmedEmber?.docIds?.length) {
            const wantIds = new Set(confirmedEmber.docIds.map(String));
            matchedReceipts = openEmberDocs.filter(d => wantIds.has(String(d.id)));
            for (const mr of matchedReceipts) {
              const mIdx = openEmberDocs.indexOf(mr);
              if (mIdx > -1) openEmberDocs.splice(mIdx, 1);
            }
            emberMatchSource = confirmedEmber.matchSource || 'manual_import';
            emberDiffAccountId = confirmedEmber.differenceAccountId || null;
          } else if (!hasExplicitEmberMap) {
            const single = this.findMatchingEmberReceipt(tx, openEmberDocs);
            if (single) {
              const mIdx = openEmberDocs.indexOf(single);
              if (mIdx > -1) openEmberDocs.splice(mIdx, 1);
              matchedReceipts = [single];
            }
          }
        }

        let outcome = 'booked_4990';
        let targetAccount = '4990';
        const emberCoOpen = matchedReceipts.some(mr => {
          const items = Array.isArray(mr?.fin_document_items) ? mr.fin_document_items : [];
          return items.some(it => isExpenseAccountId(it.account_id) && !it.cost_object_id);
        });

        if (confirmedInvMatch?.invoice && typeof this.ledger.clearInvoiceWithPayment === 'function') {
          try {
            await this.ledger.clearInvoiceWithPayment({
              invoice: confirmedInvMatch.invoice,
              bankAccountId: rowBankAccountId,
              amount: Math.abs(tx.amount),
              clearingDate: tx.postingDate,
              rawHash,
              matchScore: confirmedInvMatch.score ?? null,
              matchDetails: confirmedInvMatch.breakdown || null,
              onRetry: notifyRetry
            });
            stats.clearedInvoices++;
            outcome = 'cleared_invoice';
            targetAccount = String(confirmedInvMatch.invoice.payable_account_id || '2120');
          } catch (err) {
            if (reservedInvoice) openInvoices.push(reservedInvoice);
            if (err.code === '23505') {
              stats.skippedDuplicates++;
              outcome = 'duplicate';
            } else {
              throw err;
            }
          }
        } else if (matchedReceipts.length) {
          try {
            if (typeof this.ledger.clearEmberReceiptsWithBank === 'function') {
              await this.ledger.clearEmberReceiptsWithBank({
                emberDocs: matchedReceipts,
                bankAccountId: rowBankAccountId,
                bankAmount: tx.amount,
                postingDate: tx.postingDate,
                rawHash,
                counterparty: tx.counterparty || '',
                purpose: tx.purpose || '',
                differenceAccountId: emberDiffAccountId,
                matchSource: emberMatchSource,
                dmsRef: matchedReceipts.find(r => r.dms_ref)?.dms_ref || null,
                onRetry: notifyRetry
              });
            } else {
              await this.ledger.clearEmberReceiptWithBank({
                emberDocId: matchedReceipts[0].id,
                bankAccountId: rowBankAccountId,
                bankAmount: tx.amount,
                postingDate: tx.postingDate,
                rawHash,
                dmsRef: matchedReceipts[0].dms_ref || null,
                onRetry: notifyRetry
              });
            }
            stats.clearedEmber += matchedReceipts.length;
            if (emberCoOpen) {
              stats.clearedEmberCoOpen++;
              for (const mr of matchedReceipts) {
                stats.clearedEmberCoOpenDocs.push({
                  id: mr.id,
                  date: mr.doc_date || tx.postingDate,
                  merchant: mr.fin_merchants?.name || tx.counterparty || 'Ember-Bon',
                  amount: Number(mr.openAmount ?? mr.total_amount) || Math.abs(tx.amount)
                });
              }
            }
            outcome = 'cleared_ember';
            targetAccount = '1900';
          } catch (err) {
            if (err.code === '23505') {
              stats.skippedDuplicates++;
              outcome = 'duplicate';
              openEmberDocs.push(...matchedReceipts);
            } else {
              openEmberDocs.push(...matchedReceipts);
              throw err;
            }
          }
        } else {
          const extractedDate = globalThis.FinParse?.extractPurposeDate?.(tx.purpose, tx.postingDate);
          const effectiveDocDate = extractedDate && (!tx.docDate || extractedDate < tx.docDate)
            ? extractedDate
            : (tx.docDate || tx.postingDate);
          try {
            const res = await this.ledger.postBankTransaction({
              docDate: effectiveDocDate,
              postingDate: tx.postingDate,
              bankAccountId: rowBankAccountId,
              amount: tx.amount,
              counterparty: tx.counterparty,
              purpose: tx.purpose,
              rawHash,
              importHash: entry.importHash || rawHash,
              targetAccountId: isPresetTransfer ? rowCounterAccountId : '4990',
              skipAutoRules: isPresetTransfer,
              onRetry: notifyRetry
            });

            targetAccount = res?.targetAccountId || (isPresetTransfer ? rowCounterAccountId : '4990');
            if (res?.skipped) {
              stats.skippedDuplicates++;
              outcome = 'duplicate';
            } else if (res?.id) {
              stats.booked++;
              if (isPresetTransfer) {
                stats.autoCategorized++;
                outcome = 'booked_transfer';
                targetAccount = tx.amount < 0
                  ? `${rowBankAccountId} → ${rowCounterAccountId}`
                  : `${rowCounterAccountId} → ${rowBankAccountId}`;
              } else if (targetAccount === '4990') {
                stats.unassigned4990++;
                outcome = 'booked_4990';
              } else {
                stats.autoCategorized++;
                outcome = 'booked_rule';
              }
              if (!isPresetTransfer && typeof this.ledger.postCarbonForBankTx === 'function') {
                const cRes = await this.ledger.postCarbonForBankTx(tx, rawHash);
                if (cRes && !cRes.skipped) stats.carbonBooked++;
              }
            }
          } catch (err) {
            if (err?.code === '23505') {
              stats.skippedDuplicates++;
              outcome = 'duplicate';
            } else {
              stats.errors++;
              stats.errorItems.push({
                index: idx + 1,
                postingDate: tx.postingDate,
                counterparty: tx.counterparty || 'Buchung',
                message: err?.message || String(err)
              });
              outcome = 'error';
              targetAccount = 'Fehler';
            }
          }
        }

        existingHashes.add(rawHash);
        completed++;
        emit({
          phase: 'booking',
          done: completed,
          total: stats.total,
          stats: { ...stats },
          item: {
            index: idx + 1,
            postingDate: tx.postingDate,
            counterparty: tx.counterparty || 'Buchung',
            purpose: tx.purpose || '',
            amount: tx.amount,
            outcome,
            targetAccount,
            emberDocId: outcome === 'cleared_ember' ? (matchedReceipts.id || null) : null,
            emberCoOpen: outcome === 'cleared_ember' ? emberCoOpen : false
          }
        });
      }
    };

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, prepared.length) }, () => worker()));

    emit({ phase: stats.aborted ? 'aborted' : 'done', done: completed, total: stats.total, stats: { ...stats } });
    return stats;
  }

  /**
   * Berechnet deterministische SHA-256 import_hashes (als rawHash & importHash) für alle Zeilen.
   * - PayPal/TR mit Transaktionscode: Hash aus Quelle + Code (kein Counter nötig).
   * - DKB (und Fallback ohne Code): Stabile Sortierung nach baseKey (+ refHint) VOR dem Zählen
   *   mit occurrenceMap, sodass umgekehrte Export-Reihenfolgen identische Hashes erzeugen.
   */
  async prepareRows(rows, targetBankAccountId) {
    return await computeImportHashes(rows, targetBankAccountId);
  }

  /**
   * Lädt aktive Belege im Datumsbereich (±2 Tage) und ermittelt inhaltliche Dubletten.
   */
  async findContentDuplicates(remaining, targetBankAccountId, onRetry = null) {
    if (!remaining?.length || !window.FinParse?.findImportDuplicates) return [];
    const dates = remaining.map(p => p.tx.postingDate).filter(Boolean).sort();
    const minDate = window.FinParse.shiftDate(dates[0], -2);
    const maxDate = window.FinParse.shiftDate(dates.at(-1), 2);

    const relevantAccountIds = new Set();
    for (const p of remaining) {
      const primaryAcc = String(p.tx.targetBankAccountId || targetBankAccountId || '');
      if (primaryAcc) relevantAccountIds.add(primaryAcc);
      if (p.tx.bookingKind === 'trading' && p.tx.counterAccountId) {
        relevantAccountIds.add(String(p.tx.counterAccountId));
      }
    }
    if (!relevantAccountIds.size) return [];

    const existingDocs = [];

    for (let from = 0; ; from += 1000) {
      const { data, error } = await callWithRetry(
        () => this.sb
          .from('fin_documents')
          .select('id, posting_date, status, fin_merchants(name), fin_document_items(account_id, amount, description)')
          .neq('status', 'reversed')
          .gte('posting_date', minDate)
          .lte('posting_date', maxDate)
          .range(from, from + 999),
        { timeoutMs: 12000, retries: 1, label: 'Dubletten-Vorabprüfung', onRetry }
      );
      if (error) throw error;
      for (const doc of data || []) {
        const items = doc.fin_document_items || [];
        const matchingItems = items.filter(i => relevantAccountIds.has(String(i.account_id)));
        if (!matchingItems.length) continue;
        const itemDescs = items
          .map(i => i.description)
          .filter(desc => desc && desc !== 'Split-Buchung Bankseite');
        const commonDesc = [...new Set(itemDescs)].join(' ');
        for (const item of matchingItems) {
          existingDocs.push({
            id: doc.id,
            posting_date: doc.posting_date,
            status: doc.status,
            account_id: String(item.account_id),
            amount: Number(item.amount),
            counterparty: doc.fin_merchants?.name || '',
            description: commonDesc
          });
        }
      }
      if (!data || data.length < 1000) break;
    }

    // Erst gegen das jeweilige primäre Zielkonto (z. B. 1030 für CASH/TRADING, 1110 für DELIVERY) prüfen.
    const byPrimaryAccount = new Map();
    for (const p of remaining) {
      const acc = String(p.tx.targetBankAccountId || targetBankAccountId || '');
      if (!byPrimaryAccount.has(acc)) byPrimaryAccount.set(acc, []);
      byPrimaryAccount.get(acc).push(p);
    }

    const usedDocIds = new Set();
    const matchedIdx = new Set();
    const allMatches = [];
    const availablePool = () => existingDocs.filter(d => !usedDocIds.has(d.id));

    for (const [accId, group] of byPrimaryAccount.entries()) {
      const hits = window.FinParse.findImportDuplicates(group, availablePool(), {
        bankAccountId: accId,
        maxDays: 2,
        amountTol: 0.01
      });
      for (const m of hits) {
        if (!usedDocIds.has(m.matchedDoc.id)) {
          usedDocIds.add(m.matchedDoc.id);
          matchedIdx.add(m.idx);
          allMatches.push(m);
        }
      }
    }

    // Zweitpass für TRADING-Zeilen: prüft zusätzlich gegen 1110 (Depot),
    // um bereits als reine Depot-Bewegung importierte Altbuchungen (gleiches oder umgedrehtes Vorzeichen) abzufangen.
    const unmatchedTrading = remaining.filter(
      p => !matchedIdx.has(p.idx) && p.tx.bookingKind === 'trading' && p.tx.counterAccountId
    );
    for (const p of unmatchedTrading) {
      const depotAcc = String(p.tx.counterAccountId);
      const sameSignHits = window.FinParse.findImportDuplicates([p], availablePool(), {
        bankAccountId: depotAcc,
        maxDays: 2,
        amountTol: 0.01
      });
      if (sameSignHits.length) {
        const m = sameSignHits[0];
        usedDocIds.add(m.matchedDoc.id);
        matchedIdx.add(m.idx);
        allMatches.push({ ...m, matchedAccount: depotAcc, legacyDepotMatch: true });
        continue;
      }
      const invertedCand = { ...p, tx: { ...p.tx, amount: -Number(p.tx.amount) } };
      const invSignHits = window.FinParse.findImportDuplicates([invertedCand], availablePool(), {
        bankAccountId: depotAcc,
        maxDays: 2,
        amountTol: 0.01
      });
      if (invSignHits.length) {
        const m = invSignHits[0];
        usedDocIds.add(m.matchedDoc.id);
        matchedIdx.add(m.idx);
        allMatches.push({ ...m, tx: p.tx, matchedAccount: depotAcc, legacyDepotMatch: true });
      }
    }

    return allMatches;
  }

  /**
   * Prüft Vorschau-Zeilen vorab auf exakte Hash-Duplikate sowie potenzielle Dubletten
   * (gleiches Zahlungskonto, Betrag ±0,01 €, Datum ±2 Tage).
   */
  async checkPreviewDuplicates(rows, targetBankAccountId) {
    if (!rows?.length) return { exactHashCount: 0, potentialDuplicates: [], error: null };
    const prepared = await this.prepareRows(rows, targetBankAccountId);
    const existingHashes = await this.fetchExistingHashes(prepared);
    const exactHashCount = prepared.filter(p => existingHashes.has(p.rawHash)).length;
    const remaining = prepared.filter(p => !existingHashes.has(p.rawHash));
    if (!remaining.length || !window.FinParse?.findImportDuplicates) {
      return { exactHashCount, potentialDuplicates: [], error: null };
    }

    try {
      const potentialDuplicates = await this.findContentDuplicates(remaining, targetBankAccountId);
      return { exactHashCount, potentialDuplicates, error: null };
    } catch (e) {
      console.warn('Inhaltliche Dubletten-Vorabprüfung fehlgeschlagen:', e.message || e);
      return { exactHashCount, potentialDuplicates: [], error: e.message || String(e) };
    }
  }

  /**
   * Prüft gezielt die raw_hash-Kandidaten des aktuellen Imports in Chunks (Default: 200)
   * per .in('raw_hash', chunk) gegen public.fin_documents und umgeht so das 1.000-Zeilen-Limit.
   */
  async fetchExistingHashes(prepared, onRetry = null, chunkSize = HASH_CHUNK_SIZE) {
    const known = new Set();
    const candidates = [];
    const seen = new Set();
    for (const p of Array.isArray(prepared) ? prepared : []) {
      const raw = typeof p === 'string' ? p : (p?.rawHash ?? p?.raw_hash ?? p?.importHash ?? '');
      if (typeof raw !== 'string') continue;
      const hash = raw.trim();
      if (!hash || seen.has(hash)) continue;
      seen.add(hash);
      candidates.push(hash);
    }

    if (!candidates.length) {
      diag.add('Duplikat-Vorabprüfung: 0 gültige raw_hash-Kandidaten – keine Abfrage nötig.');
      return known;
    }

    const size = Math.max(1, Number(chunkSize) || HASH_CHUNK_SIZE);
    const totalChunks = Math.ceil(candidates.length / size);
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

    for (let i = 0; i < totalChunks; i++) {
      const chunk = candidates.slice(i * size, (i + 1) * size);
      const label = `Duplikat-Vorabprüfung (Chunk ${i + 1}/${totalChunks})`;
      const res = await callWithRetry(
        () => this.sb
          .from('fin_documents')
          .select('raw_hash')
          .in('raw_hash', chunk),
        { timeoutMs: 12000, retries: 1, label, onRetry }
      );
      if (res?.error) {
        throw new Error(`Duplikat-Vorabprüfung fehlgeschlagen (Chunk ${i + 1}/${totalChunks}): ${res.error.message || res.error}`);
      }
      for (const r of res?.data || []) {
        if (r?.raw_hash) known.add(r.raw_hash);
      }
    }

    const elapsedMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
    diag.add(`Duplikat-Vorabprüfung: ${candidates.length} Hashes in ${totalChunks} Chunk${totalChunks === 1 ? '' : 's'} geprüft · ${known.size} Duplikat${known.size === 1 ? '' : 'e'} gefunden (${elapsedMs} ms)`);
    return known;
  }

  /**
   * Lädt offene Eingangsrechnungen / Verbindlichkeiten (fin_invoices, Status 'open' / 'partially_cleared').
   * Nicht kritisch: Fehlt die Tabelle oder tritt ein Fehler auf, läuft der Import weiter.
   */
  async fetchOpenInvoices(onRetry = null) {
    try {
      const { data, error } = await callWithRetry(
        () => this.sb
          .from('fin_invoices')
          .select('*')
          .in('clearing_status', ['open', 'partially_cleared'])
          .order('due_date', { ascending: true })
          .limit(2000),
        { timeoutMs: 15000, retries: 1, label: 'Offene Rechnungen laden', onRetry }
      );
      if (error) {
        if (/fin_invoices|does not exist|42P01|PGRST205/i.test(String(error.message || ''))) return [];
        throw error;
      }
      return data || [];
    } catch (e) {
      if (/fin_invoices|does not exist|42P01|PGRST205/i.test(String(e?.message || ''))) return [];
      console.warn('OP-Abgleich (fin_invoices) übersprungen:', e.message || e);
      return [];
    }
  }

  /**
   * Lädt offene Kassenbon-Belege aus ember (Status 'open', Quelle 'ember_receipt')
   */
  async fetchOpenEmberReceipts(onRetry = null) {
    // Nicht kritisch: Schlägt das Laden fehl (z. B. Timeout), läuft der Import ohne Ember-Abgleich weiter.
    try {
      const [{ data, error }, links] = await Promise.all([
        callWithRetry(
          () => this.sb
            .from('fin_documents')
            .select('id, doc_date, status, total_amount, dms_ref, fin_merchants(name), fin_document_items(id, account_id, amount, cost_object_id)')
            .eq('source', 'ember_receipt')
            .in('status', ['open', 'partially_cleared'])
            .limit(2000),
          { timeoutMs: 25000, retries: 2, label: 'Offene Ember-Bons laden', onRetry }
        ),
        typeof this.ledger.fetchClearingLinks === 'function' ? this.ledger.fetchClearingLinks(onRetry) : Promise.resolve([])
      ]);
      let docs = data || [];
      if (error && /(cost_object_id|dms_ref|partially_cleared)/.test(error.message || '')) {
        const fallback = await callWithRetry(
          () => this.sb
            .from('fin_documents')
            .select('id, doc_date, status, total_amount, fin_merchants(name)')
            .eq('source', 'ember_receipt')
            .eq('status', 'open')
            .limit(2000),
          { timeoutMs: 25000, retries: 2, label: 'Offene Ember-Bons laden', onRetry }
        );
        if (fallback.error) throw fallback.error;
        docs = fallback.data || [];
      } else if (error) {
        throw error;
      }

      if (globalThis.FinClearing?.computeOpenAmounts) {
        const openMap = globalThis.FinClearing.computeOpenAmounts(docs, links);
        return docs
          .map(d => {
            const info = openMap.get(String(d.id));
            return {
              ...d,
              originalAmount: info?.originalAmount ?? Math.abs(Number(d.total_amount) || 0),
              openAmount: info?.openAmount ?? Math.abs(Number(d.total_amount) || 0)
            };
          })
          .filter(d => d.openAmount > 0.005);
      }
      return docs;
    } catch (e) {
      console.warn('Ember-Abgleich übersprungen:', e.message || e);
      return [];
    }
  }

  /**
   * Matching-Kriterien: Betrag (±0,05 € Toleranz) & Zeitfenster (±4 Tage Valuta)
   */
  findMatchingEmberReceipt(tx, candidates) {
    const absBank = Math.abs(tx.amount);
    const txTime = new Date(tx.postingDate).getTime();
    const maxDiffMs = 4 * 24 * 60 * 60 * 1000;

    return candidates.find((doc) => {
      const targetAmt = Number(doc.openAmount ?? doc.total_amount) || 0;
      const amountDiff = Math.abs(targetAmt - absBank);
      const docTime = new Date(doc.doc_date).getTime();
      const dateDiff = Math.abs(txTime - docTime);
      return amountDiff <= 0.05 && dateDiff <= maxDiffMs;
    }) || null;
  }
}

// --- Hilfsfunktionen (Encoding, Datenschutz, Datum, Hash) ---

export async function decodeFileSmart(file) {
  let buffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    buffer = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(new Error('Datei konnte nicht gelesen werden – bitte zuerst auf das Gerät herunterladen.'));
      r.readAsArrayBuffer(file);
    });
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

function isExpenseAccountId(accountId) {
  const id = String(accountId || '').trim();
  return /^[4-9]/.test(id) && id !== '4990';
}

function sanitizePurpose(raw) {
  // SEPA-Technik-Tags strippen, nur SVWZ+ behalten & IBANs maskieren
  let clean = raw;
  const svwzMatch = clean.match(/SVWZ\+(.+?)(?=\s+(?:EREF|MREF|CRED|KREF|ABWA)\+|$)/);
  if (svwzMatch) clean = svwzMatch[1];
  clean = clean.replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g, '[IBAN]');
  return clean.trim();
}

function parseGermanFloat(str) {
  if (!str) return NaN;
  return parseFloat(str.replace(/\./g, '').replace(',', '.').replace(/[^\d.-]/g, ''));
}

function parseLocaleFloat(str) {
  if (!str) return NaN;
  const s = String(str).replace(/[^\d.,-]/g, '').trim();
  if (!s) return NaN;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > lastDot) return parseFloat(s.replace(/\./g, '').replace(',', '.'));
  if (lastDot > lastComma) return parseFloat(s.replace(/,/g, ''));
  return parseFloat(s);
}

function parseGermanDate(str) {
  if (!str) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
  const parts = str.trim().split('.');
  if (parts.length === 3) {
    const year = parts[2].length === 2 ? `20${parts[2]}` : parts[2];
    return `${year}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
  }
  const slash = str.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slash) return `${slash[3]}-${slash[1].padStart(2, '0')}-${slash[2].padStart(2, '0')}`;
  return null;
}

export function normalizeHashText(str) {
  return String(str || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function buildImportBaseKey(tx, targetBankAccountId) {
  const sourceAccount = normalizeHashText(tx.sourceAccount || tx.targetBankAccountId || targetBankAccountId || '');
  const wertstellung = normalizeHashText(tx.wertstellung || tx.docDate || tx.postingDate || '');
  const betragCents = Math.round((Number(tx.amount) || 0) * 100);
  const normEmpfaenger = normalizeHashText(tx.counterparty || '');
  const normVerwendungszweck = normalizeHashText(tx.purpose || '');
  return `${sourceAccount}|${wertstellung}|${betragCents}|${normEmpfaenger}|${normVerwendungszweck}`;
}

/**
 * Berechnet deterministische SHA-256 import_hashes inkl. Occurrence-Counter.
 *
 * Hinweis zur Grenze bei Teil-Tagen:
 * Wenn eine CSV mitten am Tag nur eine von zwei identischen Buchungen enthält,
 * die nächste CSV aber beide, funktioniert der baseKey-Counter deterministisch
 * solange Exporte nach vollständigem Buchungstag oder Wertstellung abgegrenzt sind
 * (die erste Buchung erhält immer occ:1 und wird übersprungen, die zweite occ:2).
 */
export async function computeImportHashes(rows, targetBankAccountId) {
  const withRef = [];
  const withoutRef = [];

  for (let idx = 0; idx < rows.length; idx++) {
    const tx = rows[idx];
    const refStr = tx.ref ? String(tx.ref).trim() : '';
    if (refStr) {
      const ppMatch = refStr.match(/^pp:(.+)$/i);
      const trMatch = refStr.match(/^tr:(.+)$/i);
      const baseKey = ppMatch
        ? `paypal|${normalizeHashText(ppMatch[1])}`
        : trMatch
          ? `tr|${normalizeHashText(trMatch[1])}`
          : normalizeHashText(refStr);
      withRef.push({ idx, tx, baseKey, occurrence: 1, hashInput: baseKey });
    } else {
      const baseKey = buildImportBaseKey(tx, targetBankAccountId);
      const refHint = normalizeHashText(tx.refHint || '');
      withoutRef.push({ idx, tx, baseKey, refHint });
    }
  }

  // Stabil und deterministisch sortieren BEVOR die Occurrence-Nummern vergeben werden
  withoutRef.sort((a, b) =>
    a.baseKey.localeCompare(b.baseKey) ||
    a.refHint.localeCompare(b.refHint) ||
    (a.idx - b.idx)
  );

  const occurrenceMap = new Map();
  const numberedWithoutRef = withoutRef.map(item => {
    const occurrence = (occurrenceMap.get(item.baseKey) || 0) + 1;
    occurrenceMap.set(item.baseKey, occurrence);
    return {
      idx: item.idx,
      tx: item.tx,
      baseKey: item.baseKey,
      occurrence,
      hashInput: `${item.baseKey}|occ:${occurrence}`
    };
  });

  const all = [...withRef, ...numberedWithoutRef].sort((a, b) => a.idx - b.idx);
  const prepared = [];
  for (const item of all) {
    const importHash = await sha256(item.hashInput);
    prepared.push({
      idx: item.idx,
      tx: item.tx,
      baseKey: item.baseKey,
      occurrence: item.occurrence,
      importHash,
      rawHash: importHash
    });
  }
  return prepared;
}

async function sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}