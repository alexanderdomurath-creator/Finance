// importer.js – CSV-Parser & Hauptbuch-Belegbuchung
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
      return {
        docDate: parseGermanDate(row['Wertstellung'] || row['Belegdatum'] || row['Buchungsdatum']),
        postingDate: parseGermanDate(row['Buchungsdatum']),
        amount,
        counterparty: cp.trim(),
        purpose: sanitizePurpose(row['Verwendungszweck'] || '')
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
    accountId: '1110',
    delimiter: ',',
    headerKeys: ['Date', 'Amount'],
    altHeaderKeys: ['date', 'amount'],
    skipRows: 0,
    mapRow: (row) => {
      const rawDate = row['Date'] || row['date'] || row['datetime'] || '';
      const rawAmount = row['Amount'] ?? row['amount'] ?? '';
      return {
        docDate: parseGermanDate(rawDate),
        postingDate: parseGermanDate(rawDate),
        amount: typeof rawAmount === 'number' ? rawAmount : parseFloat(String(rawAmount).replace(',', '.')),
        counterparty: (row['Title'] || row['name'] || row['Type'] || row['type'] || 'Trade Republic').trim(),
        purpose: sanitizePurpose(row['Note'] || row['description'] || row['Type'] || row['type'] || ''),
        ref: row['transaction_id'] ? `tr:${row['transaction_id']}` : null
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
   * Hauptfunktion: CSV einlesen, gegen 1900-Bons prüfen und als Belege buchen
   */
  async importCsvFile(file, profileKey, { bankAccountId, previewData, onProgress } = {}) {
    const emit = (payload) => { if (onProgress) onProgress(payload); };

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
      skippedDuplicates: 0,
      ignoredZero: preview.ignoredZero,
      skippedInvalid: preview.skippedInvalid,
      openEmberCandidates: 0,
      total: preview.rows.length
    };
    const dailyCounters = new Map();

    // Offene ember-Kassenbons (Konto 1900) einmalig vorladen
    emit({ phase: 'ember', message: 'Lade offene Kassenbons (Konto 1900)…', done: 0, total: stats.total, stats: { ...stats } });
    const openEmberDocs = await this.fetchOpenEmberReceipts();
    stats.openEmberCandidates = openEmberDocs.length;

    emit({
      phase: 'booking',
      message: stats.total ? `Starte Verbuchung von ${stats.total} Umsätzen…` : 'Keine buchbaren Umsätze.',
      done: 0,
      total: stats.total,
      stats: { ...stats }
    });

    for (let idx = 0; idx < preview.rows.length; idx++) {
      const tx = preview.rows[idx];

      // Deterministischer Hash inkl. Tageszähler bei identischen Mehrfachbuchungen
      const baseKey = tx.ref || `${targetBankAccountId}|${tx.postingDate}|${tx.amount.toFixed(2)}|${tx.counterparty}|${tx.purpose}`;
      const count = (dailyCounters.get(baseKey) || 0) + 1;
      dailyCounters.set(baseKey, count);
      const rawHash = await sha256(tx.ref ? baseKey : `${baseKey}#${count}`);

      let outcome = 'booked';
      let targetAccount = '4990';

      // 1. Prüfen: Passt ein offener ember-Kassenbon auf Konto 1900? (Nur bei Abbuchungen)
      const matchedReceipt = tx.amount < 0
        ? this.findMatchingEmberReceipt(tx, openEmberDocs)
        : null;

      if (matchedReceipt) {
        try {
          await this.ledger.clearEmberReceiptWithBank({
            emberDocId: matchedReceipt.id,
            bankAccountId: targetBankAccountId,
            bankAmount: tx.amount,
            postingDate: tx.postingDate,
            rawHash
          });
          const mIdx = openEmberDocs.indexOf(matchedReceipt);
          if (mIdx > -1) openEmberDocs.splice(mIdx, 1);
          stats.clearedEmber++;
          outcome = 'cleared_ember';
          targetAccount = '1900';
        } catch (err) {
          if (err.code === '23505') {
            stats.skippedDuplicates++;
            outcome = 'duplicate';
          } else {
            throw err;
          }
        }
      } else {
        // 2. Reguläre Belegbuchung (Soll/Haben gegen Händler-Konto oder 4990 Klärungskonto)
        const res = await this.ledger.postBankTransaction({
          docDate: tx.docDate || tx.postingDate,
          postingDate: tx.postingDate,
          bankAccountId: targetBankAccountId,
          amount: tx.amount,
          counterparty: tx.counterparty,
          purpose: tx.purpose,
          rawHash
        });

        targetAccount = res?.targetAccountId || '4990';
        if (res?.skipped) {
          stats.skippedDuplicates++;
          outcome = 'duplicate';
        } else if (res?.id) {
          stats.booked++;
          if (targetAccount === '4990') {
            stats.unassigned4990++;
            outcome = 'booked_4990';
          } else {
            stats.autoCategorized++;
            outcome = 'booked_rule';
          }
        }
      }

      emit({
        phase: 'booking',
        done: idx + 1,
        total: stats.total,
        stats: { ...stats },
        item: {
          index: idx + 1,
          postingDate: tx.postingDate,
          counterparty: tx.counterparty || 'Buchung',
          purpose: tx.purpose || '',
          amount: tx.amount,
          outcome,
          targetAccount
        }
      });
    }

    emit({ phase: 'done', done: stats.total, total: stats.total, stats: { ...stats } });
    return stats;
  }

  /**
   * Lädt offene Kassenbon-Belege aus ember (Status 'open', Quelle 'ember_receipt')
   */
  async fetchOpenEmberReceipts() {
    const { data, error } = await this.sb
      .from('fin_documents')
      .select('id, doc_date, total_amount, fin_merchants(name)')
      .eq('source', 'ember_receipt')
      .eq('status', 'open');

    if (error) throw error;
    return data || [];
  }

  /**
   * Matching-Kriterien: Betrag (±0,05 € Toleranz) & Zeitfenster (±4 Tage Valuta)
   */
  findMatchingEmberReceipt(tx, candidates) {
    const absBank = Math.abs(tx.amount);
    const txTime = new Date(tx.postingDate).getTime();
    const maxDiffMs = 4 * 24 * 60 * 60 * 1000;

    return candidates.find((doc) => {
      const amountDiff = Math.abs(Number(doc.total_amount) - absBank);
      const docTime = new Date(doc.doc_date).getTime();
      const dateDiff = Math.abs(txTime - docTime);
      return amountDiff <= 0.05 && dateDiff <= maxDiffMs;
    }) || null;
  }
}

// --- Hilfsfunktionen (Encoding, Datenschutz, Datum, Hash) ---

async function decodeFileSmart(file) {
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

function parseGermanDate(str) {
  if (!str) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
  const parts = str.trim().split('.');
  if (parts.length === 3) {
    const year = parts[2].length === 2 ? `20${parts[2]}` : parts[2];
    return `${year}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
  }
  return null;
}

async function sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}