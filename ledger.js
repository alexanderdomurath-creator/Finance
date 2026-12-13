// ledger.js – Hauptbuch Service-Layer für Stash

// Diagnose-Log: jede Abfrage mit Dauer und Ergebnis (wird im Import-Monitor angezeigt)
export const diag = {
  entries: [],
  listeners: new Set(),
  t0: Date.now(),
  add(text) {
    const sec = ((Date.now() - this.t0) / 1000).toFixed(1).padStart(6);
    this.entries.push(`${sec}s  ${text}`);
    if (this.entries.length > 300) this.entries.shift();
    this.listeners.forEach(fn => { try { fn(); } catch {} });
  },
  reset() { this.entries = []; this.t0 = Date.now(); this.listeners.forEach(fn => { try { fn(); } catch {} }); }
};

export async function callWithRetry(fn, { timeoutMs = 15000, retries = 2, label = 'Supabase-Anfrage', onRetry = null } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let timer = null;
    const started = performance.now();
    let timedOut = false;
    try {
      const call = fn();
      // Kam die Antwort erst nach dem Timeout, im Log vermerken (Anfrage war nur langsam, nicht verloren)
      Promise.resolve(call).then(
        (r) => { if (timedOut) diag.add(`${label} #${attempt + 1}: SPÄT fertig nach ${Math.round(performance.now() - started)} ms${r?.error ? ' (Fehler: ' + (r.error.code || r.error.message) + ')' : ''}`); },
        () => {}
      );
      const res = await Promise.race([
        call,
        new Promise((_, rej) => {
          timer = setTimeout(() => { timedOut = true; rej(new Error(`${label}: Zeitüberschreitung nach ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs);
        })
      ]);
      clearTimeout(timer);
      diag.add(`${label} #${attempt + 1}: ${res?.error ? 'FEHLER ' + (res.error.code || '') + ' ' + (res.error.message || '') : 'ok'} (${Math.round(performance.now() - started)} ms)`);
      return res;
    } catch (err) {
      clearTimeout(timer);
      diag.add(`${label} #${attempt + 1}: ${timedOut ? 'TIMEOUT' : 'EXCEPTION ' + (err.message || err)} (${Math.round(performance.now() - started)} ms)`);
      lastErr = err;
      if (attempt === retries) throw err;
      if (onRetry) onRetry(attempt + 1, err);
      await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  throw lastErr;
}

export class LedgerService {
  constructor(supabase) {
    this.sb = supabase;
    this.merchantCache = new Map();
    this.closedCostObjects = new Set(); // abgeschlossene Kontierungsobjekte: nie automatisch zuordnen
    this.manualRules = [];              // manuelle Verwendungszweck-Regeln (fin_category_rules)
    this.pendingMerchantUpserts = new Map();
    // Notausgang: Hängen Händler-Schreibzugriffe (Zeitüberschreitung), werden sie für den Rest des Imports
    // übersprungen – sonst blockiert jede Zeile ~45 s. Gebucht wird dann ohne Händlerverknüpfung.
    this.merchantWritesFailed = false;
    this.carbonAvailable = false;
    this.carbonFactors = [];
    this.carbonCostObjects = [];
    this.carbonTariffs = {};
    this._reclassifyingIds = new Set();
  }

  clearMerchantCache() {
    this.merchantCache.clear();
    this.manualRules = [];
    this.pendingMerchantUpserts.clear();
    this.merchantWritesFailed = false;
  }

  async preloadCarbonContext() {
    this.carbonAvailable = false;
    if (!globalThis.FinCarbon) return;
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem('stash_carbon_tariffs_v1');
        if (raw) this.carbonTariffs = JSON.parse(raw) || {};
      }
    } catch {}
    try {
      const [facRes, coRes, probeRes] = await Promise.all([
        this.sb.from('emission_factors').select('*').order('valid_from', { ascending: false }),
        this.sb.from('fin_cost_objects').select('id, code, type, status, default_sector').order('code'),
        this.sb.from('carbon_ledger').select('id').limit(1)
      ]);
      if (probeRes.error) return; // Tabelle noch nicht migriert -> still überspringen
      this.carbonFactors = facRes.data || [];
      this.carbonCostObjects = coRes.data || [];
      this.carbonAvailable = true;
    } catch (e) {
      diag.add('CO2e-Kontext laden übersprungen: ' + (e.message || e));
    }
  }

  async postCarbonForBankTx(tx, rawHash, preferredCostObjectId = null) {
    if (!this.carbonAvailable || !globalThis.FinCarbon) return null;
    try {
      const entry = globalThis.FinCarbon.matchBankTransactionCarbon(
        { ...tx, rawHash },
        {
          costObjects: this.carbonCostObjects,
          factors: this.carbonFactors,
          tariffs: this.carbonTariffs,
          preferredCostObjectId
        }
      );
      if (!entry) return null;
      const { error } = await this.sb.from('carbon_ledger').insert(entry);
      if (error) {
        if (error.code === '23505') return { skipped: true }; // Dublettenschutz via source_ref_id
        diag.add('CO2e-Buchung fehlgeschlagen: ' + (error.message || error));
        return null;
      }
      return entry;
    } catch (e) {
      diag.add('CO2e-Buchung übersprungen: ' + (e.message || e));
      return null;
    }
  }

  /**
   * Alle vorkommenden Händler vorab in 100er-Paketen anlegen & cachen
   * (spart hunderte Einzel-Requests beim CSV-Import)
   */
  async preloadMerchants(names, onRetry = null) {
    const uniqueNames = [...new Map(
      (names || [])
        .map(n => String(n || '').trim())
        .filter(Boolean)
        .map(n => [n.toLowerCase(), n])
    ).values()];

    if (!uniqueNames.length) return;

    // 1. Alle vorhandenen Händler inkl. gespeicherter default_account_id vorab laden
    try {
      // default_cost_object_id existiert erst nach der CO-Migration: bei Fehler ohne die Spalte erneut laden
      let res = await callWithRetry(
        () => this.sb.from('fin_merchants').select('id, name, default_account_id, default_cost_object_id').limit(5000),
        { timeoutMs: 15000, retries: 2, label: 'Händlerregeln laden', onRetry }
      );
      if (res.error && /default_cost_object_id/.test(res.error.message || '')) {
        res = await callWithRetry(
          () => this.sb.from('fin_merchants').select('id, name, default_account_id').limit(5000),
          { timeoutMs: 15000, retries: 2, label: 'Händlerregeln laden', onRetry }
        );
      }
      (res.data || []).forEach(m => {
        if (m?.name) this.merchantCache.set(m.name.trim().toLowerCase(), m);
      });
      if ((res.data || []).some(m => m?.default_cost_object_id)) {
        const { data: closed } = await callWithRetry(
          () => this.sb.from('fin_cost_objects').select('id').eq('status', 'CLOSED'),
          { timeoutMs: 12000, retries: 1, label: 'Abgeschlossene Kontierungsobjekte laden', onRetry }
        );
        this.closedCostObjects = new Set((closed || []).map(c => c.id));
      }
    } catch (e) {
      console.warn('Laden fin_merchants übersprungen:', e.message || e);
    }

    // Manuelle Stichwortregeln für die Verwendungszweck-Ableitung vorab laden (Tabelle/Spalte optional)
    try {
      let ruleRes = await callWithRetry(
        () => this.sb.from('fin_category_rules').select('keyword, account_id, hits, source, manual_cost_object').eq('source', 'manual').limit(2000),
        { timeoutMs: 12000, retries: 1, label: 'Stichwortregeln laden', onRetry }
      );
      if (ruleRes.error && /manual_cost_object/.test(ruleRes.error.message || '')) {
        ruleRes = await callWithRetry(
          () => this.sb.from('fin_category_rules').select('keyword, account_id, hits, source').eq('source', 'manual').limit(2000),
          { timeoutMs: 12000, retries: 1, label: 'Stichwortregeln laden', onRetry }
        );
      }
      if (!ruleRes.error && ruleRes.data) this.manualRules = ruleRes.data;
    } catch (e) {
      console.warn('Laden fin_category_rules übersprungen:', e.message || e);
    }

    // 2. Nur diejenigen Händler neu anlegen, die noch NICHT im Cache sind
    const missingNames = uniqueNames.filter(name => !this.merchantCache.has(name.toLowerCase()));
    if (!missingNames.length) return;

    const CHUNK = 100;
    for (let i = 0; i < missingNames.length; i += CHUNK) {
      const batch = missingNames.slice(i, i + CHUNK).map(name => ({ name }));
      try {
        const { data } = await callWithRetry(
          () => this.sb.from('fin_merchants').upsert(batch, { onConflict: 'user_id,name' }).select(),
          { timeoutMs: 15000, retries: 2, label: 'Händler anlegen', onRetry }
        );
        (data || []).forEach(m => {
          if (m?.name) this.merchantCache.set(m.name.trim().toLowerCase(), m);
        });
      } catch (e) {
        console.warn('Batch-Upsert fin_merchants übersprungen:', e.message || e);
        this.merchantWritesFailed = true;
        return;
      }
    }
  }

  /**
   * 1. Einzelnen Bankumsatz als ausgeglichenen Beleg verbuchen
   */
  async postBankTransaction({
    docDate,
    postingDate,
    bankAccountId,
    amount,
    counterparty,
    purpose,
    rawHash,
    targetAccountId = '4990',
    onRetry = null
  }) {
    if (amount === 0) return null;

    const merchant = await this.upsertMerchant(counterparty, onRetry);
    const ruleMatch = this.manualRules.length && globalThis.FinRules
      ? globalThis.FinRules.suggest(`${counterparty} ${purpose}`, this.manualRules)
      : null;
    const resolvedTarget = ruleMatch?.account_id || merchant?.default_account_id || targetAccountId;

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

    const { data, error } = await callWithRetry(
      () => this.sb.rpc('fin_post_document', {
        p_doc_date: docDate,
        p_posting_date: postingDate || docDate,
        p_merchant_id: merchant?.id || null,
        p_total_amount: Math.abs(amount),
        p_status: resolvedTarget === '4990' ? 'open' : 'cleared',
        p_source: 'bank_import',
        p_raw_hash: rawHash,
        p_ember_receipt_id: null,
        p_items: items
      }),
      { timeoutMs: 15000, retries: 2, label: 'Beleg buchen', onRetry }
    );

    if (error) {
      if (error.code === '23505') return { skipped: true, targetAccountId: resolvedTarget };
      throw error;
    }
    // Standard-Kontierungsobjekt des Händlers (nur auf echte Zielkonten, nicht auf das Klärungskonto oder bei manueller CO-Pflicht)
    const coId = ruleMatch?.manual_cost_object ? null : merchant?.default_cost_object_id;
    if (coId && resolvedTarget !== '4990' && !this.closedCostObjects.has(coId)) {
      try {
        await this.applyCostObjects(data, [{ cost_object_id: coId }]); // Positionsreihenfolge: [Bank, Gegenkonto]
      } catch (e) {
        diag.add('Händler-Standardkontierung fehlgeschlagen: ' + (e.message || e));
      }
    }
    return { id: data, skipped: false, targetAccountId: resolvedTarget };
  }

  /**
   * Einzelnen Beleg stornieren (unveränderbar, Status -> reversed)
   */
  async reverseDocument(docId) {
    if (!docId) throw new Error('Beleg-ID fehlt.');
    const { error } = await callWithRetry(
      () => this.sb.rpc('fin_reverse_document', { p_doc_id: docId }),
      { timeoutMs: 12000, retries: 0, label: 'Beleg stornieren' }
    );
    if (error) {
      if (/bereits storniert|already reversed/i.test(error.message || '')) {
        throw new Error('Beleg wurde bereits storniert.');
      }
      throw error;
    }
  }

  async updateDocumentNotes(docId, notes) {
    if (!docId) return false;
    const val = typeof notes === 'string' && notes.trim() ? notes.trim() : null;
    const { error } = await callWithRetry(
      () => this.sb.from('fin_documents').update({ notes: val }).eq('id', docId),
      { timeoutMs: 12000, retries: 1, label: 'Belegnotiz speichern' }
    );
    if (error) {
      if (/\bnotes\b/i.test(error.message || '')) return false;
      throw error;
    }
    return true;
  }

  async updateDocumentDmsRef(docId, dmsRef) {
    if (!docId) return false;
    const val = dmsRef && typeof dmsRef === 'object' ? dmsRef : null;
    const { error } = await callWithRetry(
      () => this.sb.from('fin_documents').update({ dms_ref: val }).eq('id', docId),
      { timeoutMs: 12000, retries: 1, label: 'DMS-Belegreferenz speichern' }
    );
    if (error) {
      if (/\bdms_ref\b/i.test(error.message || '')) return false;
      throw error;
    }
    return true;
  }

  /**
   * 2. Beleg neu kategorisieren oder splitten (Storno-Prinzip, atomar über fin_reclassify_document)
   */
  async reclassifyOrSplitDocument(origDocId, bankAccountId, bankAmount, newSplits, options = {}) {
    if (!origDocId) throw new Error('Beleg-ID fehlt.');
    if (this._reclassifyingIds.has(origDocId)) {
      throw new Error('Beleg wird bereits umgebucht.');
    }
    this._reclassifyingIds.add(origDocId);
    try {
      const notes = options.notes && String(options.notes).trim() ? String(options.notes).trim() : null;
      const bankDescription = options.bankDescription && String(options.bankDescription).trim()
        ? String(options.bankDescription).trim()
        : 'Split-Buchung Bankseite';
      const items = [
        {
          account_id: bankAccountId,
          amount: Number(bankAmount.toFixed(2)),
          description: bankDescription
        },
        ...newSplits.map(s => ({
          account_id: s.account_id,
          amount: Number(s.amount.toFixed(2)),
          description: s.description || '',
          ...(s.cost_object_id ? { cost_object_id: s.cost_object_id } : {}),
          ...((s.accrual_months || 1) > 1 ? { accrual_months: s.accrual_months } : {})
        }))
      ];

      const { data: atomicId, error: atomicErr } = await callWithRetry(
        () => this.sb.rpc('fin_reclassify_document', {
          p_orig_doc_id: origDocId,
          p_bank_amount: Number(Math.abs(bankAmount).toFixed(2)),
          p_items: items,
          p_notes: notes
        }),
        { timeoutMs: 20000, retries: 0, label: 'Beleg atomar umbuchen' }
      );

      if (!atomicErr && atomicId) {
        if (options.preserveOpen || newSplits.some(s => s.account_id === '4990')) {
          await callWithRetry(
            () => this.sb.from('fin_documents').update({ status: 'open' }).eq('id', atomicId),
            { timeoutMs: 12000, retries: 1, label: 'Offenen Status erhalten' }
          );
        }
        return atomicId;
      }

      const msg = atomicErr?.message || '';
      const isMissingRpc = atomicErr?.code === 'PGRST202'
        || atomicErr?.code === '42883'
        || /Could not find the function.*fin_reclassify_document|function .*fin_reclassify_document.*does not exist/i.test(msg);

      if (!isMissingRpc) {
        if (/bereits storniert|already reversed/i.test(msg)) {
          diag.add(`reclassifyOrSplitDocument(${origDocId}): fin_reclassify_document meldete bereits storniert`);
          throw new Error('Beleg wurde bereits storniert oder umgebucht. Bitte Ansicht aktualisieren.');
        }
        if (atomicErr?.code === '23505') {
          const reclassHash = `reclass:${origDocId}`;
          const { data: existing } = await this.sb
            .from('fin_documents')
            .select('id')
            .eq('raw_hash', reclassHash)
            .maybeSingle();
          if (existing?.id) {
            diag.add(`Doppel-Buchung für ${origDocId} per DB-Constraint (23505) abgefangen -> nutze ${existing.id}`);
            return existing.id;
          }
        }
        throw atomicErr || new Error('Atomare Umbuchung fehlgeschlagen.');
      }

      // Fallback für Umgebungen, in denen supabase/reclassify-document.sql noch nicht eingespielt wurde
      diag.add(`reclassifyOrSplitDocument(${origDocId}): fin_reclassify_document nicht gefunden, nutze Legacy-Flow`);
      return await this._reclassifyLegacy(origDocId, bankAccountId, bankAmount, newSplits, options, items);
    } finally {
      this._reclassifyingIds.delete(origDocId);
    }
  }

  /**
   * 2b. Einzelne 4990-Position (z. B. aus dem Monatsabschluss-Wizard) per Storno & Neu
   * auf ein Zielkonto + optionales Kostenobjekt (Kostenstelle / Innenauftrag) umkontieren.
   */
  async reclassify4990Item({ documentId, itemId, targetAccountId, costObjectId = null }) {
    if (!targetAccountId || targetAccountId === '4990') {
      throw new Error('Bitte ein gültiges Zielkonto (ungleich 4990) wählen.');
    }

    const { data: origDoc, error: fetchErr } = await callWithRetry(
      () => this.sb
        .from('fin_documents')
        .select(`
          id, doc_date, posting_date, merchant_id, total_amount, source, ember_receipt_id,
          fin_document_items ( id, line_no, account_id, amount, description, cost_object_id )
        `)
        .eq('id', documentId)
        .single(),
      { timeoutMs: 12000, retries: 1, label: '4990-Beleg lesen' }
    );
    if (fetchErr) throw fetchErr;

    const { error: revErr } = await callWithRetry(
      () => this.sb.rpc('fin_reverse_document', { p_doc_id: documentId }),
      { timeoutMs: 12000, retries: 0, label: 'Beleg stornieren' }
    );
    if (revErr) throw revErr;

    const sortedItems = [...(origDoc.fin_document_items || [])].sort((a, b) => a.line_no - b.line_no);
    const newItems = sortedItems.map(it => ({
      account_id: it.id === itemId ? targetAccountId : it.account_id,
      amount: Number(Number(it.amount).toFixed(2)),
      description: it.description || '',
      cost_object_id: it.id === itemId ? (costObjectId || null) : (it.cost_object_id || null)
    }));

    const stillHas4990 = newItems.some(it => it.account_id === '4990');
    const { data: newDocId, error: postErr } = await callWithRetry(
      () => this.sb.rpc('fin_post_document', {
        p_doc_date: origDoc.doc_date,
        p_posting_date: origDoc.posting_date,
        p_merchant_id: origDoc.merchant_id,
        p_total_amount: origDoc.total_amount,
        p_status: stillHas4990 ? 'open' : 'cleared',
        p_source: origDoc.source,
        p_raw_hash: null,
        p_ember_receipt_id: origDoc.ember_receipt_id,
        p_items: newItems
      }),
      { timeoutMs: 20000, retries: 0, label: 'Umkontierten Beleg buchen' }
    );
    if (postErr) throw postErr;

    if (newDocId && newItems.some(i => i.cost_object_id)) {
      const { data: createdItems } = await this.sb
        .from('fin_document_items')
        .select('id, line_no, cost_object_id')
        .eq('document_id', newDocId)
        .order('line_no');
      if (createdItems) {
        for (let idx = 0; idx < newItems.length; idx++) {
          const targetCostObj = newItems[idx]?.cost_object_id;
          const row = createdItems[idx];
          if (row && targetCostObj && row.cost_object_id !== targetCostObj) {
            await this.sb
              .from('fin_document_items')
              .update({ cost_object_id: targetCostObj })
              .eq('id', row.id);
          }
        }
      }
    }
    return newDocId;
  }

  async _reclassifyLegacy(origDocId, bankAccountId, bankAmount, newSplits, options, items) {
    const { data: origDoc, error: origErr } = await callWithRetry(
      () => this.sb
        .from('fin_documents')
        .select('status, doc_date, posting_date, merchant_id, source, ember_receipt_id')
        .eq('id', origDocId)
        .single(),
      { timeoutMs: 12000, retries: 1, label: 'Ursprungsbeleg lesen' }
    );
    if (origErr) throw origErr;
    if (origDoc.status === 'reversed') {
      diag.add(`reclassifyOrSplitDocument(${origDocId}): Ursprungsbeleg war bereits reversed`);
      throw new Error('Beleg wurde bereits storniert oder umgebucht. Bitte Ansicht aktualisieren.');
    }

    // Kein automatischer Retry beim Storno; bereits stornierte Belege dürfen nie erneut gebucht werden
    const { error: revErr } = await callWithRetry(
      () => this.sb.rpc('fin_reverse_document', { p_doc_id: origDocId }),
      { timeoutMs: 12000, retries: 0, label: 'Beleg stornieren' }
    );
    if (revErr) {
      if (/bereits storniert|already reversed/i.test(revErr.message || '')) {
        diag.add(`reclassifyOrSplitDocument(${origDocId}): fin_reverse_document meldete bereits storniert`);
        throw new Error('Beleg wurde bereits storniert oder umgebucht. Bitte Ansicht aktualisieren.');
      }
      throw revErr;
    }

    const plainItems = items.map(({ account_id, amount, description }) => ({ account_id, amount, description }));
    const reclassHash = `reclass:${origDocId}`;
    const keepOpen = Boolean(options.preserveOpen) || newSplits.some(s => s.account_id === '4990') || (origDoc.source === 'ember_receipt' && origDoc.status === 'open');
    let { data, error } = await callWithRetry(
      () => this.sb.rpc('fin_post_document', {
        p_doc_date: origDoc.doc_date,
        p_posting_date: origDoc.posting_date,
        p_merchant_id: origDoc.merchant_id,
        p_total_amount: Math.abs(bankAmount),
        p_status: keepOpen ? 'open' : 'cleared',
        p_source: origDoc.source,
        p_raw_hash: reclassHash,
        p_ember_receipt_id: origDoc.ember_receipt_id,
        p_items: plainItems
      }),
      { timeoutMs: 20000, retries: 0, label: 'Neuen Split-Beleg buchen' }
    );

    if (error) {
      if (error.code === '23505') {
        const { data: existing } = await this.sb
          .from('fin_documents')
          .select('id')
          .eq('raw_hash', reclassHash)
          .maybeSingle();
        if (!existing?.id) throw error;
        diag.add(`Doppel-Buchung für ${origDocId} per DB-Constraint (23505) abgefangen -> nutze ${existing.id}`);
        data = existing.id;
      } else {
        throw error;
      }
    }
    // Bon-Positionen (Amber) wandern auf den neuen Beleg; nicht kritisch (Tabelle optional)
    if (origDoc.source === 'ember_receipt') {
      const { error: lErr } = await this.sb.from('fin_receipt_lines').update({ document_id: data }).eq('document_id', origDocId);
      if (lErr) diag.add('Bon-Positionen nicht umgehängt: ' + (lErr.message || lErr));
    }
    const { error: psErr } = await this.sb.from('fin_payslips').update({ matched_document_id: data }).eq('matched_document_id', origDocId);
    if (psErr && !/fin_payslips|does not exist|42P01|PGRST205|schema cache/i.test(psErr.message || '')) {
      diag.add('Gehaltsabrechnung nicht umgehängt: ' + (psErr.message || psErr));
    }
    await this.applyCostObjects(data, newSplits);
    if (options.notes && String(options.notes).trim()) {
      await this.updateDocumentNotes(data, options.notes);
    }
    if (options.dmsRef || origDoc.dms_ref) {
      await this.updateDocumentDmsRef(data, options.dmsRef || origDoc.dms_ref);
    }
    return data;
  }

  /**
   * Stornierten Beleg für "Rückgängig" wiederherstellen (Storno-Prinzip: neuer Beleg mit p_raw_hash: null).
   */
  async restoreDocument(snapshot) {
    if (!snapshot) throw new Error('Beleg-Snapshot fehlt.');
    const origItems = [...(snapshot.items || [])].sort((a, b) => (a.line_no ?? 0) - (b.line_no ?? 0));
    if (!origItems.length) throw new Error('Beleg-Snapshot enthält keine Positionen.');
    const items = origItems.map(i => ({
      account_id: i.account_id,
      amount: Number(Number(i.amount).toFixed(2)),
      description: i.description || ''
    }));
    const debitSum = items.reduce((s, i) => s + (i.amount > 0 ? i.amount : 0), 0);
    const totalAmount = Number((snapshot.total_amount ?? debitSum).toFixed(2));
    const status = snapshot.status === 'open' ? 'open' : 'cleared';

    const { data, error } = await callWithRetry(
      () => this.sb.rpc('fin_post_document', {
        p_doc_date: snapshot.doc_date,
        p_posting_date: snapshot.posting_date,
        p_merchant_id: snapshot.merchant_id || null,
        p_total_amount: totalAmount,
        p_status: status,
        p_source: snapshot.source || 'csv',
        p_raw_hash: null,
        p_ember_receipt_id: snapshot.ember_receipt_id || null,
        p_items: items
      }),
      { timeoutMs: 20000, retries: 0, label: 'Beleg wiederherstellen' }
    );
    if (error) throw error;

    if (snapshot.source === 'ember_receipt' && snapshot.replaced_doc_id) {
      const { error: lErr } = await this.sb.from('fin_receipt_lines').update({ document_id: data }).eq('document_id', snapshot.replaced_doc_id);
      if (lErr) diag.add('Bon-Positionen nicht zurückgehängt: ' + (lErr.message || lErr));
    }

    if (origItems.some(i => i.cost_object_id || (i.accrual_months || 1) > 1)) {
      const { data: newDoc, error: readErr } = await callWithRetry(
        () => this.sb.from('fin_documents').select('id, fin_document_items ( id, line_no )').eq('id', data).single(),
        { timeoutMs: 12000, retries: 1, label: 'Positionen lesen' }
      );
      if (readErr) throw readErr;
      const newItems = [...(newDoc?.fin_document_items || [])].sort((a, b) => a.line_no - b.line_no);
      for (let i = 0; i < origItems.length; i++) {
        const src = origItems[i];
        const dst = newItems[i];
        if (!dst || (!src.cost_object_id && !((src.accrual_months || 1) > 1))) continue;
        const { error: upErr } = await callWithRetry(
          () => this.sb.from('fin_document_items')
            .update({ cost_object_id: src.cost_object_id || null, accrual_months: src.accrual_months || 1 })
            .eq('id', dst.id),
          { timeoutMs: 12000, retries: 1, label: 'Kontierung wiederherstellen' }
        );
        if (upErr) throw upErr;
      }
    }
    if (snapshot.notes && String(snapshot.notes).trim()) {
      await this.updateDocumentNotes(data, snapshot.notes);
    }
    if (snapshot.dms_ref) {
      await this.updateDocumentDmsRef(data, snapshot.dms_ref);
    }
    return data;
  }

  /**
   * CO-Kontierung: setzt cost_object_id / accrual_months auf den Positionen eines neuen Belegs.
   * Positionsreihenfolge = [Bankzeile, ...newSplits] (nach line_no). Ohne Kontierung kein Request.
   * Ein Fehler (z. B. Spalte fehlt) wird als Hinweis geworfen; die Buchung selbst bleibt bestehen.
   */
  async applyCostObjects(docId, splits) {
    if (!docId || !splits.some(s => s.cost_object_id || (s.accrual_months || 1) > 1)) return;
    try {
      const { data: doc, error } = await callWithRetry(
        () => this.sb.from('fin_documents').select('id, fin_document_items ( id, line_no )').eq('id', docId).single(),
        { timeoutMs: 12000, retries: 1, label: 'Positionen lesen' }
      );
      if (error) throw error;
      const items = [...(doc?.fin_document_items || [])].sort((a, b) => a.line_no - b.line_no);
      for (let i = 0; i < splits.length; i++) {
        const item = items[i + 1]; // Index 0 = Bankzeile
        const s = splits[i];
        if (!item || (!s.cost_object_id && !((s.accrual_months || 1) > 1))) continue;
        const { error: upErr } = await callWithRetry(
          () => this.sb.from('fin_document_items')
            .update({ cost_object_id: s.cost_object_id || null, accrual_months: s.accrual_months || 1 })
            .eq('id', item.id),
          { timeoutMs: 12000, retries: 1, label: 'Kontierung setzen' }
        );
        if (upErr) throw upErr;
      }
    } catch (e) {
      throw new Error('Beleg gebucht, aber Kontierungsobjekt nicht gesetzt: ' + (e.message || e));
    }
  }

  /**
   * 3. Offene Kassenbons aus ember (Konto 1900) beim Bank-Import ausgleichen
   */
  async clearEmberReceiptWithBank({
    emberDocId,
    bankAccountId,
    bankAmount,
    postingDate,
    rawHash,
    onRetry = null
  }) {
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

    const { data: clearingDocId, error } = await callWithRetry(
      () => this.sb.rpc('fin_post_document', {
        p_doc_date: postingDate,
        p_posting_date: postingDate,
        p_merchant_id: null,
        p_total_amount: Math.abs(bankAmount),
        p_status: 'cleared',
        p_source: 'bank_import',
        p_raw_hash: rawHash,
        p_ember_receipt_id: null,
        p_items: items
      }),
      { timeoutMs: 15000, retries: 2, label: 'Ember-Bon ausgleichen', onRetry }
    );
    if (error) throw error;

    await callWithRetry(
      () => this.sb.from('fin_documents').update({ status: 'cleared' }).eq('id', emberDocId),
      { timeoutMs: 12000, retries: 1, label: 'Ember-Bon Status setzen', onRetry }
    );

    return clearingDocId;
  }

  async upsertMerchant(name, onRetry = null) {
    if (!name) return null;
    const cleanName = name.trim();
    if (!cleanName) return null;
    const key = cleanName.toLowerCase();
    if (this.merchantCache.has(key)) return this.merchantCache.get(key);
    if (this.merchantWritesFailed) return null;

    if (this.pendingMerchantUpserts.has(key)) {
      return await this.pendingMerchantUpserts.get(key);
    }

    const upsertPromise = (async () => {
      try {
        const { data } = await callWithRetry(
          () => this.sb
            .from('fin_merchants')
            .upsert({ name: cleanName }, { onConflict: 'user_id,name' })
            .select()
            .single(),
          { timeoutMs: 15000, retries: 2, label: 'Händler speichern', onRetry }
        );
        if (data) {
          this.merchantCache.set(key, data);
          return data;
        }
      } catch (err) {
        console.warn(`Händler-Upsert für "${cleanName}" übersprungen (${err.message || err})`);
        this.merchantWritesFailed = true;
      } finally {
        this.pendingMerchantUpserts.delete(key);
      }
      return null;
    })();

    this.pendingMerchantUpserts.set(key, upsertPromise);
    return await upsertPromise;
  }
}
