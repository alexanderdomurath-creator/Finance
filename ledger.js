// ledger.js – Hauptbuch Service-Layer für Stash
export class LedgerService {
  constructor(supabase) {
    this.sb = supabase;
    this.merchantCache = new Map();
  }

  clearMerchantCache() {
    this.merchantCache.clear();
  }

  /**
   * 1. Einzelnen Bankumsatz als ausgeglichenen Beleg verbuchen
   * bankAccountId: z.B. '1010' (DKB Giro) oder '2110' (DKB Visa)
   * amount: Positiv = Eingang auf Bankkonto, Negativ = Abbuchung vom Bankkonto
   */
  async postBankTransaction({
    docDate,
    postingDate,
    bankAccountId,
    amount,
    counterparty,
    purpose,
    rawHash,
    targetAccountId = '4990' // Standard: Klärungskonto bis zur Kategorisierung
  }) {
    if (amount === 0) return null; // 0,00 € DKB-Infozeilen überspringen

    // Optional: Händler anlegen/finden & Default-Konto prüfen
    const merchant = await this.upsertMerchant(counterparty);
    const resolvedTarget = merchant?.default_account_id || targetAccountId;

    // Soll = positiv, Haben = negativ
    // Eingang auf Bank (+100): Soll Bank (+100), Haben Ertrag/Klärung (-100)
    // Ausgang von Bank (-50): Soll Aufwand/Klärung (+50), Haben Bank (-50)
    const items = [
      {
        account_id: bankAccountId,
        amount: Number(amount.toFixed(2)),
        description: `${counterparty} – ${purpose}`.trim()
      },
      {
        account_id: resolvedTarget,
        amount: Number((-amount).toFixed(2)),
        description: purpose
      }
    ];

    const { data, error } = await this.sb.rpc('fin_post_document', {
      p_doc_date: docDate,
      p_posting_date: postingDate || docDate,
      p_merchant_id: merchant?.id || null,
      p_total_amount: Math.abs(amount),
      p_status: resolvedTarget === '4990' ? 'open' : 'cleared',
      p_source: 'bank_import',
      p_raw_hash: rawHash,
      p_ember_receipt_id: null,
      p_items: items
    });

    if (error) {
      // Duplikat über raw_hash (Postgres Error 23505) still überspringen
      if (error.code === '23505') return { skipped: true, targetAccountId: resolvedTarget };
      throw error;
    }
    return { id: data, skipped: false, targetAccountId: resolvedTarget };
  }

  /**
   * 2. Beleg neu kategorisieren oder splitten (Storno-Prinzip!)
   * splits: Array von { account_id, amount, description } (Vorzeichen wie Bankbewegung oder als Soll/Haben)
   */
  async reclassifyOrSplitDocument(origDocId, bankAccountId, bankAmount, newSplits) {
    // 1. Ursprungsbeleg lesen, bevor storniert wird
    const { data: origDoc, error: origErr } = await this.sb
      .from('fin_documents')
      .select('doc_date, posting_date, merchant_id, source, ember_receipt_id')
      .eq('id', origDocId)
      .single();
    if (origErr) throw origErr;

    // 2. Alten Beleg sauber stornieren
    const { error: revErr } = await this.sb.rpc('fin_reverse_document', {
      p_doc_id: origDocId
    });
    if (revErr) throw revErr;

    // 3. Neuen Split-Beleg aufbauen (Bankseite + Gegenpositionen)
    const items = [
      {
        account_id: bankAccountId,
        amount: Number(bankAmount.toFixed(2)),
        description: 'Split-Buchung Bankseite'
      },
      ...newSplits.map(s => ({
        account_id: s.account_id,
        amount: Number(s.amount.toFixed(2)), // Muss in Summe -bankAmount ergeben!
        description: s.description || ''
      }))
    ];

    const { data, error } = await this.sb.rpc('fin_post_document', {
      p_doc_date: origDoc.doc_date,
      p_posting_date: origDoc.posting_date,
      p_merchant_id: origDoc.merchant_id,
      p_total_amount: Math.abs(bankAmount),
      p_status: 'cleared',
      p_source: origDoc.source,
      p_raw_hash: null, // Hash gehört dem Originalbeleg als Import-Sperre
      p_ember_receipt_id: origDoc.ember_receipt_id,
      p_items: items
    });

    if (error) throw error;
    return data;
  }

  /**
   * 3. Offene Kassenbons aus ember (Konto 1900) beim Bank-Import ausgleichen
   */
  async clearEmberReceiptWithBank({
    emberDocId,
    bankAccountId,
    bankAmount, // z.B. -45.20
    postingDate,
    rawHash
  }) {
    // Ausgleichsbuchung: Soll 1900 Verrechnungskonto (+45.20) an Haben 1010 Bank (-45.20)
    const items = [
      {
        account_id: '1900',
        amount: Math.abs(bankAmount),
        description: 'Clearing Kassenbon ember'
      },
      {
        account_id: bankAccountId,
        amount: -Math.abs(bankAmount),
        description: 'Bankabbuchung Kassenbon'
      }
    ];

    const { data: clearingDocId, error } = await this.sb.rpc('fin_post_document', {
      p_doc_date: postingDate,
      p_posting_date: postingDate,
      p_merchant_id: null,
      p_total_amount: Math.abs(bankAmount),
      p_status: 'cleared',
      p_source: 'bank_import',
      p_raw_hash: rawHash,
      p_ember_receipt_id: null,
      p_items: items
    });
    if (error) throw error;

    // Ursprünglichen ember-Vorerfassungsbeleg auf 'cleared' setzen
    await this.sb
      .from('fin_documents')
      .update({ status: 'cleared' })
      .eq('id', emberDocId);

    return clearingDocId;
  }

  async upsertMerchant(name) {
    if (!name) return null;
    const cleanName = name.trim();
    if (!cleanName) return null;
    const key = cleanName.toLowerCase();
    if (this.merchantCache.has(key)) return this.merchantCache.get(key);
    const { data } = await this.sb
      .from('fin_merchants')
      .upsert({ name: cleanName }, { onConflict: 'user_id,name' })
      .select()
      .single();
    if (data) this.merchantCache.set(key, data);
    return data;
  }
}