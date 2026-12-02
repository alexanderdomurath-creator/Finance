// importer.js – CSV-Parser & Hauptbuch-Belegbuchung
export const BANK_PROFILES = {
  dkb_giro: {
    accountId: '1010',
    delimiter: ';',
    skipRows: 4, // DKB Header-Metazeilen überspringen (ggf. an aktuelles DKB-Layout anpassen)
    mapRow: (row) => ({
      docDate: parseGermanDate(row['Belegdatum'] || row['Buchungsdatum']),
      postingDate: parseGermanDate(row['Buchungsdatum']),
      amount: parseGermanFloat(row['Betrag (€)'] || row['Betrag']),
      counterparty: (row['Zahlungsempfänger*in'] || row['Auftraggeber / Begünstigter'] || '').trim(),
      purpose: sanitizePurpose(row['Verwendungszweck'] || '')
    })
  },
  dkb_visa: {
    accountId: '2110',
    delimiter: ';',
    skipRows: 4,
    mapRow: (row) => ({
      docDate: parseGermanDate(row['Belegdatum']),
      postingDate: parseGermanDate(row['Wertstellung'] || row['Belegdatum']),
      amount: parseGermanFloat(row['Betrag (€)'] || row['Betrag']),
      counterparty: (row['Beschreibung'] || row['Umsatzbeschreibung'] || '').trim(),
      purpose: sanitizePurpose(row['Beschreibung'] || '')
    })
  },
  tr_csv: {
    accountId: '1110',
    delimiter: ',',
    skipRows: 0,
    mapRow: (row) => ({
      docDate: row['Date']?.slice(0, 10),
      postingDate: row['Date']?.slice(0, 10),
      amount: parseFloat(row['Amount']),
      counterparty: (row['Title'] || row['Type'] || 'Trade Republic').trim(),
      purpose: sanitizePurpose(row['Note'] || row['Type'] || '')
    })
  }
};

export class BankImporter {
  constructor(supabase, ledgerService) {
    this.sb = supabase;
    this.ledger = ledgerService;
  }

  /**
   * Hauptfunktion: CSV einlesen, gegen 1900-Bons prüfen und als Belege buchen
   */
  async importCsvFile(file, profileKey) {
    const profile = BANK_PROFILES[profileKey];
    if (!profile) throw new Error(`Unbekanntes Bankprofil: ${profileKey}`);

    const text = await decodeFileSmart(file);
    const cleanedText = text.split(/\r?\n/).slice(profile.skipRows).join('\n');

    const parsed = Papa.parse(cleanedText, {
      header: true,
      delimiter: profile.delimiter,
      skipEmptyLines: true
    });

    const stats = { booked: 0, clearedEmber: 0, skippedDuplicates: 0, ignoredZero: 0 };
    const dailyCounters = new Map();

    // Offene ember-Kassenbons (Konto 1900) einmalig vorladen
    const openEmberDocs = await this.fetchOpenEmberReceipts();

    for (const rawRow of parsed.data) {
      const tx = profile.mapRow(rawRow);
      if (!tx.postingDate || isNaN(tx.amount)) continue;

      // 0,00 € Info-Buchungen (z. B. DKB Rechnungsabschluss) überspringen
      if (tx.amount === 0) {
        stats.ignoredZero++;
        continue;
      }

      // Deterministischer Hash inkl. Tageszähler bei identischen Mehrfachbuchungen
      const baseKey = `${profile.accountId}|${tx.postingDate}|${tx.amount.toFixed(2)}|${tx.counterparty}|${tx.purpose}`;
      const count = (dailyCounters.get(baseKey) || 0) + 1;
      dailyCounters.set(baseKey, count);
      const rawHash = await sha256(`${baseKey}#${count}`);

      // 1. Prüfen: Passt ein offener ember-Kassenbon auf Konto 1900? (Nur bei Abbuchungen)
      const matchedReceipt = tx.amount < 0
        ? this.findMatchingEmberReceipt(tx, openEmberDocs)
        : null;

      if (matchedReceipt) {
        try {
          await this.ledger.clearEmberReceiptWithBank({
            emberDocId: matchedReceipt.id,
            bankAccountId: profile.accountId,
            bankAmount: tx.amount,
            postingDate: tx.postingDate,
            rawHash
          });
          // Aus Kandidatenliste entfernen, damit ein Bon nicht doppelt gematcht wird
          const idx = openEmberDocs.indexOf(matchedReceipt);
          if (idx > -1) openEmberDocs.splice(idx, 1);
          stats.clearedEmber++;
        } catch (err) {
          if (err.code === '23505') stats.skippedDuplicates++;
          else throw err;
        }
        continue;
      }

      // 2. Reguläre Belegbuchung (Soll/Haben gegen Händler-Konto oder 4990 Klärungskonto)
      const res = await this.ledger.postBankTransaction({
        docDate: tx.docDate || tx.postingDate,
        postingDate: tx.postingDate,
        bankAccountId: profile.accountId,
        amount: tx.amount,
        counterparty: tx.counterparty,
        purpose: tx.purpose,
        rawHash
      });

      if (res?.skipped) stats.skippedDuplicates++;
      else if (res?.id) stats.booked++;
    }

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
  const buffer = await file.arrayBuffer();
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