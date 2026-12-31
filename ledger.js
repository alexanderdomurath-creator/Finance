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

export function formatSupabaseError(err, fallback = 'Unbekannter Datenbankfehler') {
  if (!err) return fallback;
  const parts = [];
  const msg = err.message || (typeof err === 'string' ? err : '');
  if (msg) parts.push(msg);
  if (err.code) parts.push(`Code: ${err.code}`);
  if (err.details) parts.push(`Details: ${err.details}`);
  if (err.hint) parts.push(`Hinweis: ${err.hint}`);
  return parts.length ? parts.join(' | ') : fallback;
}

export async function callWithRetry(fn, { timeoutMs = 15000, retries = 2, label = 'Supabase-Anfrage', onRetry = null } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let timer = null;
    const started = performance.now();
    let timedOut = false;
    try {
      // WICHTIG: Supabase PostgrestBuilder ist ein *lazy thenable* (kein echtes Promise).
      // Jeder direkte .then()-Aufruf auf dem Builder würde den HTTP-Request erneut ausführen!
      // Deshalb einmalig in ein echtes Promise verpacken -> garantiert genau 1 Ausführung.
      const call = Promise.resolve(fn());
      // Kam die Antwort erst nach dem Timeout, im Log vermerken (Anfrage war nur langsam, nicht verloren)
      call.then(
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
      diag.add(`${label} #${attempt + 1}: ${res?.error ? 'FEHLER ' + formatSupabaseError(res.error) : 'ok'} (${Math.round(performance.now() - started)} ms)`);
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
    this._recentlyReclassified = new Map();
    this._postingInvoiceKeys = new Set();
    this._fiscalPeriodsCache = null;
    this._fiscalPeriodsLoadedAt = 0;
  }

  clearMerchantCache() {
    this.merchantCache.clear();
    this.manualRules = [];
    this.pendingMerchantUpserts.clear();
    this.merchantWritesFailed = false;
  }

  clearFiscalPeriodsCache() {
    this._fiscalPeriodsCache = null;
    this._fiscalPeriodsLoadedAt = 0;
  }

  /**
   * Lädt gespeicherte Periodensperren (fiscal_periods) mit 60-Sekunden-Cache.
   * Fehlt die Tabelle (noch nicht migriert), wird fehlertolerant [] zurückgegeben.
   */
  async loadFiscalPeriods(onRetry = null, { force = false } = {}) {
    const ttlMs = 60_000;
    if (!force && Array.isArray(this._fiscalPeriodsCache) && (Date.now() - this._fiscalPeriodsLoadedAt) < ttlMs) {
      return this._fiscalPeriodsCache;
    }
    const isMissingTable = (err) => {
      const msg = String(err?.message || '');
      return err?.code === '42P01' || err?.code === 'PGRST205' || /does not exist|schema cache|not find the table/i.test(msg);
    };
    try {
      const { data, error } = await callWithRetry(
        () => this.sb.from('fiscal_periods').select('period, year, status').eq('status', 'closed'),
        { timeoutMs: 10000, retries: 1, label: 'Periodensperren prüfen', onRetry }
      );
      if (error) {
        if (isMissingTable(error)) {
          this._fiscalPeriodsCache = [];
          this._fiscalPeriodsLoadedAt = Date.now();
          return [];
        }
        throw error;
      }
      this._fiscalPeriodsCache = Array.isArray(data) ? data : [];
      this._fiscalPeriodsLoadedAt = Date.now();
      return this._fiscalPeriodsCache;
    } catch (err) {
      if (isMissingTable(err)) {
        this._fiscalPeriodsCache = [];
        this._fiscalPeriodsLoadedAt = Date.now();
        return [];
      }
      throw err;
    }
  }

  /**
   * Prüft, ob die Buchungsperiode (YYYY-MM / YYYY) für das übergebene Datum geöffnet ist.
   * Wirft eine Fehlermeldung, wenn Monat oder Geschäftsjahr abgeschlossen/gesperrt sind.
   */
  async assertPeriodOpen(postingDate, onRetry = null) {
    const d = String(postingDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;

    const fiscalPeriods = await this.loadFiscalPeriods(onRetry);
    if (!fiscalPeriods.length) return;

    if (globalThis.FinClosing && typeof globalThis.FinClosing.isPeriodLocked === 'function') {
      const lock = globalThis.FinClosing.isPeriodLocked(d, fiscalPeriods);
      if (lock?.locked) {
        throw new Error(lock.reason || `Periode ${lock.period || d.slice(0, 7)} ist abgeschlossen und gesperrt.`);
      }
      return;
    }

    const ym = d.slice(0, 7);
    const y = d.slice(0, 4);
    for (const fp of fiscalPeriods) {
      if (!fp || fp.status !== 'closed') continue;
      if (fp.period === y) {
        throw new Error(`Geschäftsjahr ${y} ist abgeschlossen und gesperrt.`);
      }
      if (fp.period === ym) {
        throw new Error(`Periode ${ym} ist abgeschlossen und gesperrt.`);
      }
    }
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
   * Lädt Händlerregeln, abgeschlossene Kontierungsobjekte und manuelle Stichwortregeln
   * parallel per Promise.allSettled (jeder Teilschritt bleibt im Diagnose-Log sichtbar).
   */
  async preloadMerchantContext(onRetry = null) {
    const loadMerchants = async () => {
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
      } catch (e) {
        console.warn('Laden fin_merchants übersprungen:', e.message || e);
      }
    };

    const loadClosedCostObjects = async () => {
      try {
        const { data: closed, error } = await callWithRetry(
          () => this.sb.from('fin_cost_objects').select('id').eq('status', 'CLOSED'),
          { timeoutMs: 12000, retries: 1, label: 'Abgeschlossene Kontierungsobjekte laden', onRetry }
        );
        if (error) {
          if (!/fin_cost_objects|does not exist|42P01|PGRST205/i.test(error.message || '')) {
            console.warn('Laden fin_cost_objects übersprungen:', error.message || error);
          }
          return;
        }
        this.closedCostObjects = new Set((closed || []).map(c => c.id));
      } catch (e) {
        console.warn('Laden fin_cost_objects übersprungen:', e.message || e);
      }
    };

    const loadManualRules = async () => {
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
    };

    await Promise.allSettled([
      loadMerchants(),
      loadClosedCostObjects(),
      loadManualRules()
    ]);
  }

  /**
   * Alle vorkommenden Händler vorab in 100er-Paketen anlegen & cachen
   * (spart hunderte Einzel-Requests beim CSV-Import)
   */
  async preloadMerchants(names, onRetry = null, { skipContext = false } = {}) {
    const uniqueNames = [...new Map(
      (names || [])
        .map(n => String(n || '').trim())
        .filter(Boolean)
        .map(n => [n.toLowerCase(), n])
    ).values()];

    if (!uniqueNames.length) return;

    // 1. Vorab-Kontext (Händlerregeln, abgeschlossene CO-Objekte, Stichwortregeln) laden,
    //    sofern nicht bereits parallel in der Import-Vorabphase erfolgt.
    if (!skipContext) {
      await this.preloadMerchantContext(onRetry);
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
    importHash = null,
    targetAccountId = '4990',
    skipAutoRules = false,
    onRetry = null
  }) {
    if (amount === 0) return null;

    const effectiveImportHash = importHash || rawHash || null;
    const merchant = skipAutoRules ? null : await this.upsertMerchant(counterparty, onRetry);
    const ruleMatch = !skipAutoRules && this.manualRules.length && globalThis.FinRules
      ? globalThis.FinRules.suggest(`${counterparty} ${purpose}`, this.manualRules)
      : null;
    const resolvedTarget = skipAutoRules
      ? targetAccountId
      : (ruleMatch?.account_id || merchant?.default_account_id || targetAccountId);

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

    // Standardpfad: import_hash === raw_hash wird bereits über p_raw_hash in fin_post_document übergeben
    // und per BEFORE INSERT-Trigger (trg_fin_documents_sync_import_hash) atomar in import_hash gespiegelt.
    // Ein separates HTTP-UPDATE erfolgt nur noch im Sonderfall, falls ein abweichender importHash übergeben wurde.
    if (data && effectiveImportHash && effectiveImportHash !== rawHash && typeof this.sb?.from === 'function') {
      try {
        const { error: ihErr } = await callWithRetry(
          () => this.sb.from('fin_documents').update({ import_hash: effectiveImportHash }).eq('id', data),
          { timeoutMs: 10000, retries: 1, label: 'Import-Hash setzen', onRetry }
        );
        if (ihErr) {
          if (ihErr.code === '23505') {
            // Race-Condition: Beleg existiert bereits unter diesem import_hash -> neuen Beleg sauber stornieren
            try { await this.reverseDocument(data); } catch {}
            return { skipped: true, targetAccountId: resolvedTarget };
          }
          if (!/import_hash/i.test(ihErr.message || '')) {
            diag.add('import_hash konnte nicht gesetzt werden: ' + (ihErr.message || ihErr));
          }
        }
      } catch (e) {
        if (!/import_hash/i.test(e?.message || '')) {
          diag.add('import_hash-Update übersprungen: ' + (e?.message || e));
        }
      }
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
  _isNonReversibleDoc({ status, reversedBy, docType, reversalOfKey, source } = {}) {
    const normStatus = String(status || '').trim().toLowerCase();
    const normType = String(docType || '').trim().toUpperCase();
    const normSource = String(source || '').trim().toLowerCase();
    return normStatus === 'reversed'
      || Boolean(reversedBy)
      || normType === 'ST'
      || Boolean(reversalOfKey)
      || normSource === 'reversal';
  }

  async reverseDocument(docId, options = {}) {
    if (!docId) throw new Error('Beleg-ID fehlt.');
    const docKey = String(docId);
    if (this._isNonReversibleDoc({
      status: options.localStatus,
      reversedBy: options.localReversedBy,
      docType: options.localDocType ?? options.docType,
      reversalOfKey: options.reversalOfKey,
      source: options.source
    })) {
      const err = new Error('Stornobelege (ST) oder bereits stornierte Belege können nicht erneut storniert werden.');
      err.code = 'P0001';
      err.alreadyReversed = true;
      throw err;
    }
    const parallelRequest = this._reclassifyingIds.has(docKey);
    if (parallelRequest) {
      throw new Error('Beleg wird bereits umgebucht.');
    }
    this._reclassifyingIds.add(docKey);
    try {
      const { error, status } = await callWithRetry(
        () => this.sb.rpc('fin_reverse_document', { p_doc_id: docId }),
        { timeoutMs: 12000, retries: 0, label: 'Beleg stornieren' }
      );
      if (error) {
        if (/bereits storniert|already reversed/i.test(error.message || '')) {
          this._logConflict({
            voucherId: docKey,
            action: 'storno',
            localStatus: options.localStatus ?? null,
            localReversedBy: options.localReversedBy ?? null,
            localUpdatedAt: options.localUpdatedAt ?? null,
            serverStatus: status ?? error?.status ?? null,
            serverError: { code: error?.code ?? null, message: error?.message ?? null },
            serverCount: null,
            parallelRequest
          });
          throw new Error('Beleg wurde bereits storniert oder umgebucht. Bitte Ansicht aktualisieren.');
        }
        throw error;
      }
    } finally {
      this._reclassifyingIds.delete(docKey);
    }
  }

  async _findExistingReclass(origDocId) {
    if (!origDocId || typeof this.sb?.from !== 'function') return null;
    try {
      const reclassHash = `reclass:${origDocId}`;
      const { data: existing } = await this.sb
        .from('fin_documents')
        .select('id')
        .eq('raw_hash', reclassHash)
        .maybeSingle();
      return existing?.id || null;
    } catch {
      return null;
    }
  }

  _logConflict(details) {
    const line = `[Stash/Conflict] ${JSON.stringify(details)}`;
    diag.add(line);
    if (typeof console !== 'undefined') {
      console.warn('[Stash/Ledger] Konflikt beim Stornieren/Umbuchen:', details);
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

  async listDocumentLinks(docId) {
    if (!docId) return [];
    const id = String(docId);
    const { data, error } = await callWithRetry(
      () => this.sb
        .from('document_links')
        .select('id, source_doc_id, target_doc_id, link_type, note, created_at')
        .or(`source_doc_id.eq.${id},target_doc_id.eq.${id}`)
        .order('created_at', { ascending: false }),
      { timeoutMs: 12000, retries: 1, label: 'Beleg-Verknüpfungen laden' }
    );
    if (error) {
      if (/document_links/i.test(error.message || '') && /(does not exist|schema cache|42P01|PGRST205)/i.test(`${error.message || ''} ${error.code || ''}`)) {
        return null;
      }
      throw error;
    }
    return (data || []).map(row => {
      const isSource = String(row.source_doc_id) === id;
      return {
        ...row,
        direction: isSource ? 'out' : 'in',
        other_doc_id: String(isSource ? row.target_doc_id : row.source_doc_id)
      };
    });
  }

  async createDocumentLink(sourceDocId, targetDocId, { linkType = 'reference', note = null } = {}) {
    const src = String(sourceDocId || '').trim();
    const tgt = String(targetDocId || '').trim();
    if (!src || !tgt) throw new Error('Quell- und Zielbeleg sind erforderlich.');
    if (src === tgt) throw new Error('Ein Beleg kann nicht mit sich selbst verknüpft werden.');
    const allowed = new Set(['clearing', 'reference', 'adjustment']);
    const normalizedType = allowed.has(String(linkType || '').toLowerCase())
      ? String(linkType).toLowerCase()
      : 'reference';
    const cleanNote = typeof note === 'string' && note.trim() ? note.trim() : null;
    const { data, error } = await callWithRetry(
      () => this.sb
        .from('document_links')
        .insert({
          source_doc_id: src,
          target_doc_id: tgt,
          link_type: normalizedType,
          note: cleanNote
        })
        .select('id, source_doc_id, target_doc_id, link_type, note, created_at')
        .single(),
      { timeoutMs: 12000, retries: 1, label: 'Beleg verknüpfen' }
    );
    if (error) {
      const msg = `${error.message || ''} ${error.code || ''}`;
      if (/document_links/i.test(error.message || '') && /(does not exist|schema cache|42P01|PGRST205)/i.test(msg)) {
        return { missingTable: true, link: null };
      }
      if (/duplicate|unique|23505/i.test(msg)) {
        return { duplicate: true, link: null };
      }
      throw error;
    }
    return { link: data, duplicate: false, missingTable: false };
  }

  async deleteDocumentLink(linkId) {
    if (!linkId) return false;
    const { error } = await callWithRetry(
      () => this.sb.from('document_links').delete().eq('id', linkId),
      { timeoutMs: 12000, retries: 1, label: 'Beleg-Verknüpfung lösen' }
    );
    if (error) {
      if (/document_links/i.test(error.message || '') && /(does not exist|schema cache|42P01|PGRST205)/i.test(`${error.message || ''} ${error.code || ''}`)) {
        return false;
      }
      throw error;
    }
    return true;
  }

  async updateDocumentStatus(docId, status) {
    if (!docId) throw new Error('Beleg-ID fehlt.');
    if (status !== 'open' && status !== 'cleared') {
      throw new Error(`Ungültiger Belegstatus: ${status}`);
    }
    const { error } = await callWithRetry(
      () => this.sb.from('fin_documents').update({ status }).eq('id', docId),
      { timeoutMs: 12000, retries: 1, label: 'Belegstatus aktualisieren' }
    );
    if (error) throw error;
    return true;
  }

  /**
   * Datum eines offenen Postens (z. B. OCR-Fehler bei ember_receipt) direkt korrigieren.
   * Aktualisiert doc_date & posting_date; created_at bleibt unverändert, sofern keine neue Uhrzeit angegeben wird.
   * Nur für status = 'open' zulässig (Reversal-Only-Prinzip für ausgeglichene/verbuchte Belege).
   */
  async updateDocumentDate(docId, newDate, { newTime = null, origCreatedAt = null } = {}) {
    if (!docId) throw new Error('Beleg-ID fehlt.');
    const dateStr = String(newDate || '').trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
    if (!m) throw new Error('Bitte ein gültiges Datum im Format JJJJ-MM-TT eingeben.');
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const probe = new Date(Date.UTC(y, mo - 1, d));
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() + 1 !== mo || probe.getUTCDate() !== d) {
      throw new Error('Ungültiges Kalenderdatum.');
    }

    const payload = { doc_date: dateStr, posting_date: dateStr };
    if (newTime !== null && newTime !== undefined && String(newTime).trim() !== '') {
      const tm = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(newTime).trim());
      if (!tm) throw new Error('Bitte eine gültige Uhrzeit im Format HH:MM eingeben.');
      const hh = Number(tm[1]);
      const mm = Number(tm[2]);
      const base = origCreatedAt ? new Date(origCreatedAt) : new Date();
      const sec = Number.isNaN(base.getTime()) ? 0 : base.getSeconds();
      const ms = Number.isNaN(base.getTime()) ? 0 : base.getMilliseconds();
      const updated = new Date(y, mo - 1, d, hh, mm, sec, ms);
      if (!Number.isNaN(updated.getTime())) {
        payload.created_at = updated.toISOString();
      }
    }

    const { data, error } = await callWithRetry(
      () => this.sb
        .from('fin_documents')
        .update(payload)
        .eq('id', docId)
        .eq('status', 'open')
        .select('id, doc_date, posting_date, created_at')
        .maybeSingle(),
      { timeoutMs: 12000, retries: 1, label: 'Belegdatum aktualisieren' }
    );
    if (error) throw error;
    if (!data) {
      throw new Error('Datum kann nur für offene Posten geändert werden.');
    }
    return data;
  }

  /**
   * 2. Beleg neu kategorisieren oder splitten (Storno-Prinzip, atomar über fin_reclassify_document)
   */
  async reclassifyOrSplitDocument(origDocId, bankAccountId, bankAmount, newSplits, options = {}) {
    if (!origDocId) throw new Error('Beleg-ID fehlt.');
    const docKey = String(origDocId);
    if (this._isNonReversibleDoc({
      status: options.localStatus,
      reversedBy: options.localReversedBy,
      docType: options.localDocType ?? options.docType,
      reversalOfKey: options.reversalOfKey,
      source: options.source
    })) {
      const err = new Error('Stornobelege (ST) oder bereits stornierte Belege können nicht umgebucht werden.');
      err.code = 'P0001';
      err.alreadyReversed = true;
      throw err;
    }
    const recent = this._recentlyReclassified.get(docKey);
    if (recent && (Date.now() - recent.ts) < 60000) {
      diag.add(`reclassifyOrSplitDocument(${docKey}): Doppel-Aufruf abgefangen -> bereits umgebucht auf ${recent.newDocId}`);
      return recent.newDocId;
    }
    if (this._reclassifyingIds.has(docKey)) {
      throw new Error('Beleg wird bereits umgebucht.');
    }
    this._reclassifyingIds.add(docKey);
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

      const { data: atomicId, error: atomicErr, status: atomicStatus } = await callWithRetry(
        () => this.sb.rpc('fin_reclassify_document', {
          p_orig_doc_id: origDocId,
          p_bank_amount: Number(Math.abs(bankAmount).toFixed(2)),
          p_items: items,
          p_notes: notes
        }),
        { timeoutMs: 20000, retries: 0, label: 'Beleg atomar umbuchen' }
      );

      if (!atomicErr && atomicId) {
        this._recentlyReclassified.set(docKey, { newDocId: atomicId, ts: Date.now() });
        if (options.preserveOpen || newSplits.some(s => s.account_id === '4990')) {
          const { data: openRow, error: openErr } = await callWithRetry(
            () => this.sb
              .from('fin_documents')
              .update({ status: 'open' })
              .eq('id', atomicId)
              .select('id, status')
              .maybeSingle(),
            { timeoutMs: 12000, retries: 1, label: 'Offenen Status erhalten' }
          );
          if (openErr || !openRow || openRow.status !== 'open') {
            const detail = openErr?.message || `status=${openRow?.status ?? 'unbekannt'}`;
            diag.add(`Offenen Status für ${atomicId} nicht gesetzt: ${detail}`);
            throw openErr || new Error(`Umbuchung wurde gespeichert, aber der Status „Offen“ konnte nicht erhalten werden (${detail}). Bitte Ansicht aktualisieren.`);
          }
        }
        return atomicId;
      }

      const msg = atomicErr?.message || '';
      const isMissingRpc = atomicErr?.code === 'PGRST202'
        || atomicErr?.code === '42883'
        || /Could not find the function.*fin_reclassify_document|function .*fin_reclassify_document.*does not exist/i.test(msg);

      if (!isMissingRpc) {
        if (atomicErr?.code === 'P0001' || /bereits storniert|already reversed/i.test(msg)) {
          const existingId = await this._findExistingReclass(origDocId);
          this._logConflict({
            voucherId: docKey,
            action: 'umbuchen',
            localStatus: options.localStatus ?? null,
            localReversedBy: options.localReversedBy ?? null,
            localUpdatedAt: options.localUpdatedAt ?? null,
            serverStatus: atomicStatus ?? atomicErr?.status ?? null,
            serverError: { code: atomicErr?.code ?? null, message: msg },
            serverCount: existingId ? 1 : 0,
            parallelRequest: false
          });
          diag.add(`reclassifyOrSplitDocument(${origDocId}): P0001 bereits storniert (existingReclass=${existingId || 'none'}) -> Fehler weitergeleitet (kein falscher Erfolg)`);
          const revErr = new Error('Dieser Beleg wurde bereits storniert – Ansicht wurde aktualisiert.');
          revErr.code = atomicErr?.code || 'P0001';
          revErr.details = atomicErr?.details ?? null;
          revErr.hint = atomicErr?.hint ?? null;
          revErr.status = atomicStatus ?? atomicErr?.status ?? 400;
          revErr.alreadyReversed = true;
          revErr.existingDocId = existingId || null;
          throw revErr;
        }
        if (atomicErr?.code === '23505') {
          const existingId = await this._findExistingReclass(origDocId);
          diag.add(`reclassifyOrSplitDocument(${origDocId}): 23505 Konflikt (existingReclass=${existingId || 'none'}) -> Fehler weitergeleitet`);
          const dupErr = new Error(formatSupabaseError(atomicErr, 'Beleg wurde bereits umgebucht.'));
          dupErr.code = '23505';
          dupErr.details = atomicErr?.details ?? null;
          dupErr.hint = atomicErr?.hint ?? null;
          dupErr.status = atomicStatus ?? atomicErr?.status ?? 409;
          dupErr.alreadyReversed = Boolean(existingId);
          dupErr.existingDocId = existingId || null;
          throw dupErr;
        }
        console.error('[Stash/Ledger] Atomare Umbuchung fehlgeschlagen:', atomicErr);
        const enriched = new Error(formatSupabaseError(atomicErr, 'Atomare Umbuchung fehlgeschlagen.'));
        if (atomicErr && typeof atomicErr === 'object') {
          enriched.code = atomicErr.code ?? null;
          enriched.details = atomicErr.details ?? null;
          enriched.hint = atomicErr.hint ?? null;
          enriched.status = atomicStatus ?? atomicErr.status ?? null;
        }
        throw enriched;
      }

      // Fallback für Umgebungen, in denen supabase/reclassify-document.sql noch nicht eingespielt wurde
      diag.add(`reclassifyOrSplitDocument(${origDocId}): fin_reclassify_document nicht gefunden, nutze Legacy-Flow`);
      return await this._reclassifyLegacy(origDocId, bankAccountId, bankAmount, newSplits, options, items);
    } finally {
      this._reclassifyingIds.delete(docKey);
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
        .select('status, reversed_by_doc_id, doc_type, reversal_of_key, doc_date, posting_date, merchant_id, source, ember_receipt_id, dms_ref')
        .eq('id', origDocId)
        .single(),
      { timeoutMs: 12000, retries: 1, label: 'Ursprungsbeleg lesen' }
    );
    if (origErr) throw origErr;
    if (this._isNonReversibleDoc({
      status: origDoc.status,
      reversedBy: origDoc.reversed_by_doc_id,
      docType: origDoc.doc_type,
      reversalOfKey: origDoc.reversal_of_key,
      source: origDoc.source
    })) {
      this._logConflict({
        voucherId: String(origDocId),
        action: 'umbuchen',
        localStatus: options.localStatus ?? null,
        localReversedBy: options.localReversedBy ?? null,
        localUpdatedAt: options.localUpdatedAt ?? null,
        serverStatus: origDoc.status,
        serverError: { code: 'P0001', message: 'status=reversed' },
        serverCount: null,
        parallelRequest: false
      });
      const revErr = new Error('Dieser Beleg wurde bereits storniert – Ansicht wurde aktualisiert.');
      revErr.code = 'P0001';
      revErr.alreadyReversed = true;
      throw revErr;
    }

    // Kein automatischer Retry beim Storno; bereits stornierte Belege dürfen nie erneut gebucht werden
    const { error: revErr, status: revStatus } = await callWithRetry(
      () => this.sb.rpc('fin_reverse_document', { p_doc_id: origDocId }),
      { timeoutMs: 12000, retries: 0, label: 'Beleg stornieren' }
    );
    if (revErr) {
      if (revErr?.code === 'P0001' || /bereits storniert|already reversed/i.test(revErr.message || '')) {
        this._logConflict({
          voucherId: String(origDocId),
          action: 'umbuchen',
          localStatus: options.localStatus ?? null,
          localReversedBy: options.localReversedBy ?? null,
          localUpdatedAt: options.localUpdatedAt ?? null,
          serverStatus: revStatus ?? revErr?.status ?? null,
          serverError: { code: revErr?.code ?? null, message: revErr?.message ?? null },
          serverCount: null,
          parallelRequest: false
        });
        const conflictErr = new Error('Dieser Beleg wurde bereits storniert – Ansicht wurde aktualisiert.');
        conflictErr.code = revErr?.code || 'P0001';
        conflictErr.alreadyReversed = true;
        throw conflictErr;
      }
      throw revErr;
    }

    const plainItems = items.map(({ account_id, amount, description }) => ({ account_id, amount, description }));
    const reclassHash = `reclass:${origDocId}`;
    const hasOpSplit = newSplits.some(s => ['4990', '1900', '1300', '1310', '1320', '2120'].includes(String(s.account_id)));
    const keepOpen = Boolean(options.preserveOpen)
      || newSplits.some(s => s.account_id === '4990')
      || (origDoc.status === 'open' && hasOpSplit)
      || (origDoc.source === 'ember_receipt' && origDoc.status === 'open');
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
    this._recentlyReclassified.set(String(origDocId), { newDocId: data, ts: Date.now() });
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
    if (!docId || !splits.some(s => s.cost_object_id || s.equipment_id || (s.accrual_months || 1) > 1)) return;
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
        if (!item || (!s.cost_object_id && !s.equipment_id && !((s.accrual_months || 1) > 1))) continue;
        const patch = { cost_object_id: s.cost_object_id || null, accrual_months: s.accrual_months || 1 };
        if (s.equipment_id) patch.equipment_id = s.equipment_id;
        const { error: upErr } = await callWithRetry(
          () => this.sb.from('fin_document_items')
            .update(patch)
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
   * 3. Offene Kassenbons aus ember (Konto 1900) beim Bank-Import oder manuell ausgleichen (1:1 sowie n:1)
   */
  async fetchClearingLinks(onRetry = null) {
    try {
      const { data, error } = await callWithRetry(
        () => this.sb
          .from('fin_clearing_links')
          .select('*')
          .eq('is_reversed', false)
          .order('created_at', { ascending: false }),
        { timeoutMs: 12000, retries: 1, label: 'Clearing-Verknüpfungen laden', onRetry }
      );
      if (error) {
        if (/fin_clearing_links|does not exist|42P01|PGRST205/i.test(String(error.message || ''))) return [];
        throw error;
      }
      return data || [];
    } catch (e) {
      if (/fin_clearing_links|does not exist|42P01|PGRST205/i.test(String(e?.message || ''))) return [];
      console.warn('Clearing-Verknüpfungen konnten nicht geladen werden:', e?.message || e);
      return [];
    }
  }

  async clearEmberReceiptsWithBank({
    emberDocs = [],
    bankAccountId,
    bankAmount,
    postingDate,
    rawHash = null,
    merchantId = null,
    counterparty = '',
    purpose = '',
    differenceAccountId = null,
    matchSource = 'auto_import',
    dmsRef = null,
    note = null,
    onRetry = null
  }) {
    if (!Array.isArray(emberDocs) || !emberDocs.length) {
      throw new Error('Mindestens ein offener 1900-Beleg ist erforderlich.');
    }
    const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100 || 0;
    const absBank = r2(Math.abs(Number(bankAmount) || 0));
    if (absBank <= 0) throw new Error('Zahlungsbetrag muss > 0 sein.');

    const normalized = emberDocs.map(d => {
      const orig = r2(d.originalAmount ?? d.total_amount ?? 0);
      const open = r2(d.openAmount ?? orig);
      return { id: d.id, originalAmount: orig, openAmount: open, dms_ref: d.dms_ref || null };
    });

    const totalOpen = r2(normalized.reduce((s, d) => s + d.openAmount, 0));
    const diff = r2(absBank - totalOpen);
    const hasDiffAccount = Boolean(differenceAccountId);

    // Zuteilung pro Bon: bei Differenzkonto wird jeder Bon voll ausgeglichen, sonst Teilzahlung bis absBank
    const allocations = [];
    let remainingBank = absBank;
    for (const d of normalized) {
      const alloc = hasDiffAccount
        ? d.openAmount
        : r2(Math.min(remainingBank, d.openAmount));
      if (alloc > 0.005) {
        allocations.push({ ...d, alloc });
        remainingBank = r2(remainingBank - alloc);
      }
    }
    if (!allocations.length) {
      throw new Error('Kein ausgleichbarer Betrag auf den ausgewählten 1900-Belegen.');
    }

    const totalCleared1900 = r2(allocations.reduce((s, a) => s + a.alloc, 0));
    const bookedDiff = r2(absBank - totalCleared1900);
    const isBatch = allocations.length > 1;
    const descPrefix = isBatch ? `Sammelausgleich (${allocations.length} Bons 1900)` : 'Clearing Kassenbon ember';
    const bankDesc = counterparty
      ? `${counterparty}${purpose ? ` – ${purpose}` : ''}`
      : (isBatch ? `Bankabbuchung Sammelausgleich (${allocations.length} Bons)` : 'Bankabbuchung Kassenbon');

    const items = [
      {
        account_id: '1900',
        amount: totalCleared1900,
        description: descPrefix
      },
      {
        account_id: bankAccountId,
        amount: -absBank,
        description: bankDesc
      }
    ];

    let effectiveDiffAcc = differenceAccountId || null;
    if (Math.abs(bookedDiff) > 0.005) {
      effectiveDiffAcc = effectiveDiffAcc || '4990';
      items.push({
        account_id: effectiveDiffAcc,
        amount: bookedDiff,
        description: `Clearing-Differenz 1900 (${bookedDiff >= 0 ? '+' : ''}${bookedDiff.toFixed(2)} €)`
      });
    }

    const { data: clearingDocId, error } = await callWithRetry(
      () => this.sb.rpc('fin_post_document', {
        p_doc_date: postingDate,
        p_posting_date: postingDate,
        p_merchant_id: merchantId || null,
        p_total_amount: absBank,
        p_status: 'cleared',
        p_source: rawHash ? 'bank_import' : 'manual_clearing',
        p_raw_hash: rawHash,
        p_ember_receipt_id: null,
        p_items: items
      }),
      { timeoutMs: 15000, retries: 2, label: 'Ember-Bon(s) ausgleichen', onRetry }
    );
    if (error) throw error;

    const groupId = typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : '00000000-0000-4000-8000-' + Math.random().toString(16).slice(2, 14).padEnd(12, '0');

    // Verknüpfungen in fin_clearing_links speichern (abwärtskompatibel falls Tabelle fehlt)
    if (clearingDocId) {
      const linkRows = allocations.map((a, idx) => ({
        clearing_group_id: groupId,
        open_document_id: a.id,
        clearing_document_id: clearingDocId,
        account_id: '1900',
        cleared_amount: a.alloc,
        difference_amount: idx === 0 ? bookedDiff : 0,
        difference_account_id: idx === 0 && Math.abs(bookedDiff) > 0.005 ? effectiveDiffAcc : null,
        clearing_date: postingDate,
        match_source: matchSource,
        note: note || null,
        is_reversed: false
      }));
      try {
        const { error: linkErr } = await callWithRetry(
          () => this.sb.from('fin_clearing_links').insert(linkRows),
          { timeoutMs: 12000, retries: 1, label: 'Clearing-Verknüpfung speichern', onRetry }
        );
        if (linkErr && !/fin_clearing_links|does not exist|42P01|PGRST205/i.test(String(linkErr.message || ''))) {
          throw linkErr;
        }
      } catch (e) {
        if (!/fin_clearing_links|does not exist|42P01|PGRST205/i.test(String(e?.message || ''))) {
          console.warn('fin_clearing_links Insert fehlgeschlagen:', e?.message || e);
        }
      }
    }

    // Status jedes betroffenen 1900-Belegs konsistent aktualisieren
    for (const a of allocations) {
      const nextStatus = a.alloc >= a.openAmount - 0.005 ? 'cleared' : 'partially_cleared';
      try {
        const { error: stErr } = await callWithRetry(
          () => this.sb.from('fin_documents').update({ status: nextStatus }).eq('id', a.id).neq('status', 'reversed').is('reversed_by_doc_id', null),
          { timeoutMs: 12000, retries: 1, label: 'Ember-Bon Status setzen', onRetry }
        );
        if (stErr && nextStatus === 'partially_cleared' && /check constraint|partially_cleared/i.test(String(stErr.message || ''))) {
          await this.sb.from('fin_documents').update({ status: 'open' }).eq('id', a.id);
        }
      } catch { /* ignore */ }
    }

    const effectiveDms = dmsRef || normalized.find(d => d.dms_ref)?.dms_ref || null;
    if (effectiveDms && typeof effectiveDms === 'object' && clearingDocId) {
      await this.updateDocumentDmsRef(clearingDocId, effectiveDms).catch(() => {});
    }

    return { clearingDocId, clearingGroupId: groupId, allocations, differenceAmount: bookedDiff };
  }

  async clearEmberReceiptWithBank({
    emberDocId,
    bankAccountId,
    bankAmount,
    postingDate,
    rawHash,
    dmsRef = null,
    onRetry = null
  }) {
    const res = await this.clearEmberReceiptsWithBank({
      emberDocs: [{ id: emberDocId, openAmount: Math.abs(bankAmount), originalAmount: Math.abs(bankAmount), dms_ref: dmsRef }],
      bankAccountId,
      bankAmount,
      postingDate,
      rawHash,
      dmsRef,
      matchSource: 'auto_import',
      onRetry
    });
    return res.clearingDocId;
  }

  /**
   * 3b. Clearing-Gruppe (1:1 oder n:1) sauber lösen (Unmatch):
   * - Verknüpfungen als gelöst markieren
   * - Ausgleichsbeleg stornieren (raw_hash bleibt als Duplikatsperre erhalten!)
   * - Zahlungsseite als offenen 4990-Beleg wiederherstellen (damit Bankumsatz nicht verloren geht)
   * - Status der 1900-Belege anhand verbleibender aktiver Links auf open / partially_cleared setzen
   */
  async unmatchClearingGroup(groupId, onRetry = null) {
    if (!groupId) throw new Error('Ungültige Clearing-Gruppe.');
    const { data: links, error: qErr } = await callWithRetry(
      () => this.sb
        .from('fin_clearing_links')
        .select('*')
        .eq('clearing_group_id', groupId)
        .eq('is_reversed', false),
      { timeoutMs: 12000, retries: 1, label: 'Clearing-Gruppe laden', onRetry }
    );
    if (qErr) throw qErr;
    if (!links?.length) return { groupId, restoredDocIds: [] };

    const clearingDocId = links[0].clearing_document_id;
    let bankToRestore = null;

    if (clearingDocId) {
      const { data: clearDoc } = await callWithRetry(
        () => this.sb
          .from('fin_documents')
          .select('id, doc_date, posting_date, merchant_id, total_amount, source, status, fin_document_items(account_id, amount, description)')
          .eq('id', clearingDocId)
          .single(),
        { timeoutMs: 12000, retries: 1, label: 'Ausgleichsbeleg prüfen', onRetry }
      );
      if (clearDoc && clearDoc.status !== 'reversed') {
        const items = clearDoc.fin_document_items || [];
        const bankIt = items.find(i => /^(10|11|12|21)\d{2}$/.test(String(i.account_id)) && String(i.account_id) !== '1900');
        if (bankIt && Number(bankIt.amount) < 0) {
          bankToRestore = {
            docDate: clearDoc.doc_date || clearDoc.posting_date,
            postingDate: clearDoc.posting_date,
            merchantId: clearDoc.merchant_id || null,
            bankAccountId: String(bankIt.account_id),
            bankAmount: Number(bankIt.amount),
            description: bankIt.description || 'Bankumsatz (Clearing gelöst)'
          };
        }

        const { error: revErr } = await callWithRetry(
          () => this.sb.rpc('fin_reverse_document', { p_doc_id: clearingDocId }),
          { timeoutMs: 15000, retries: 1, label: 'Ausgleichsbeleg stornieren', onRetry }
        );
        if (revErr && !/bereits storniert|already reversed/i.test(String(revErr.message || ''))) {
          throw revErr;
        }
      }
    }

    const { error: markErr } = await callWithRetry(
      () => this.sb
        .from('fin_clearing_links')
        .update({ is_reversed: true, reversed_at: new Date().toISOString() })
        .eq('clearing_group_id', groupId)
        .eq('is_reversed', false),
      { timeoutMs: 12000, retries: 1, label: 'Verknüpfung lösen', onRetry }
    );
    if (markErr) throw markErr;

    if (bankToRestore) {
      const absAmt = Math.abs(bankToRestore.bankAmount);
      await callWithRetry(
        () => this.sb.rpc('fin_post_document', {
          p_doc_date: bankToRestore.docDate,
          p_posting_date: bankToRestore.postingDate,
          p_merchant_id: bankToRestore.merchantId,
          p_total_amount: absAmt,
          p_status: 'open',
          p_source: 'bank_import',
          p_raw_hash: null,
          p_ember_receipt_id: null,
          p_items: [
            { account_id: bankToRestore.bankAccountId, amount: -absAmt, description: bankToRestore.description },
            { account_id: '4990', amount: absAmt, description: 'Ungeklärt (Clearing 1900 gelöst)' }
          ]
        }),
        { timeoutMs: 15000, retries: 1, label: 'Bankumsatz auf 4990 wiederherstellen', onRetry }
      );
    }

    const openDocIds = [...new Set(links.map(l => String(l.open_document_id)))];
    for (const openId of openDocIds) {
      const { data: remLinks } = await this.sb
        .from('fin_clearing_links')
        .select('cleared_amount')
        .eq('open_document_id', openId)
        .eq('is_reversed', false);
      const remCleared = (remLinks || []).reduce((s, r) => s + (Number(r.cleared_amount) || 0), 0);
      const { data: origDoc } = await this.sb
        .from('fin_documents')
        .select('total_amount')
        .eq('id', openId)
        .single();
      const origAmt = Math.abs(Number(origDoc?.total_amount) || 0);
      let nextStatus = 'open';
      if (remCleared > 0.005) {
        nextStatus = remCleared >= origAmt - 0.005 ? 'cleared' : 'partially_cleared';
      }
      await this.sb.from('fin_documents').update({ status: nextStatus }).eq('id', openId);
    }

    return { groupId, restoredDocIds: openDocIds };
  }

  /**
   * 3c. Vorhandenen offenen 4990-Bankbeleg nachträglich mit 1..n offenen 1900-Bons verknüpfen
   */
  async linkExistingPaymentToEmberDocs({
    clearingDoc,
    emberDocs = [],
    differenceAccountId = null,
    matchSource = 'manual_journal',
    note = null,
    onRetry = null
  }) {
    if (!clearingDoc?.id) throw new Error('Ungültiger Zahlungsbeleg.');
    const items = clearingDoc.fin_document_items || [];
    const bankItem = items.find(i => /^(10|11|12|21)\d{2}$/.test(String(i.account_id)) && String(i.account_id) !== '1900');
    if (!bankItem) throw new Error('Kein Zahlungskonto am Beleg gefunden.');

    const { error: revErr } = await callWithRetry(
      () => this.sb.rpc('fin_reverse_document', { p_doc_id: clearingDoc.id }),
      { timeoutMs: 15000, retries: 1, label: 'Ausgangsbeleg für Clearing stornieren', onRetry }
    );
    if (revErr && !/bereits storniert|already reversed/i.test(String(revErr.message || ''))) {
      throw revErr;
    }

    return this.clearEmberReceiptsWithBank({
      emberDocs,
      bankAccountId: String(bankItem.account_id),
      bankAmount: Math.abs(Number(bankItem.amount) || 0),
      postingDate: clearingDoc.posting_date || clearingDoc.doc_date,
      rawHash: null,
      merchantId: clearingDoc.merchant_id || null,
      counterparty: clearingDoc.fin_merchants?.name || '',
      purpose: bankItem.description || '',
      differenceAccountId,
      matchSource,
      note,
      onRetry
    });
  }

  /**
   * 3d. Revisionssicherer Postenausgleich auf Positionsebene (analog SAP AUGBL / AUGDT).
   * Setzt clearing_id und cleared_at auf alle übergebenen fin_document_items.
   */
  async clearLineItems({ itemIds = [], docIds = [], clearingId = null, clearedAt = null, onRetry = null } = {}) {
    const uniqueItemIds = [...new Set((itemIds || []).filter(Boolean).map(String))];
    if (!uniqueItemIds.length) {
      throw new Error('Mindestens eine Buchungszeile muss zum Ausgleichen ausgewählt sein.');
    }
    const gid = clearingId || (typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
          const r = Math.random() * 16 | 0;
          return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
        }));
    const ts = clearedAt || new Date().toISOString();

    const { error: upErr } = await callWithRetry(
      () => this.sb
        .from('fin_document_items')
        .update({ clearing_id: gid, cleared_at: ts })
        .in('id', uniqueItemIds),
      { timeoutMs: 12000, retries: 1, label: 'Ausgleichs-ID (clearing_id) setzen', onRetry }
    );
    if (upErr) {
      if (/clearing_id|cleared_at|42703|PGRST204/i.test(String(upErr.message || ''))) {
        throw new Error('Spalten clearing_id / cleared_at fehlen in Supabase. Bitte Migration supabase/migrations/20261226_document_items_clearing_id.sql ausführen.');
      }
      throw upErr;
    }

    // Status betroffener Belege auf 'cleared' setzen, falls keine offenen OP-Zeilen mehr verbleiben
    const uniqueDocIds = [...new Set((docIds || []).filter(Boolean).map(String))];
    for (const docId of uniqueDocIds) {
      try {
        const { data: docItems, error: iErr } = await this.sb
          .from('fin_document_items')
          .select('id, account_id, clearing_id')
          .eq('document_id', docId);
        if (iErr || !docItems) continue;
        const opItems = docItems.filter(it => ['1900', '1300', '1310', '1320', '2120'].includes(String(it.account_id)));
        const hasOpen4990 = docItems.some(it => String(it.account_id) === '4990');
        if (opItems.length > 0 && !hasOpen4990 && opItems.every(it => Boolean(it.clearing_id))) {
          await this.sb.from('fin_documents').update({ status: 'cleared' }).eq('id', docId);
        }
      } catch { /* non-fatal */ }
    }

    return { clearingId: gid, clearedAt: ts, itemIds: uniqueItemIds, docIds: uniqueDocIds };
  }

  /**
   * 3e. Differenz ausbuchen (z. B. Trinkgeld auf 4510 – Essen) & alle beteiligten Zeilen mit
   * derselben clearing_id / cleared_at ausgleichen, sodass Summe(clearingAccountId) === 0,00 €.
   */
  async postClearingDifferenceAndClear({
    items = [],
    clearingAccountId = '1900',
    offsetAccountId = '4510',
    costObjectId = null,
    description = 'Trinkgeld / Differenz',
    postingDate = null,
    merchantId = null,
    onRetry = null
  } = {}) {
    if (!Array.isArray(items) || items.length < 2) {
      throw new Error('Mindestens zwei offene Positionen sind erforderlich.');
    }
    const sumCents = items.reduce((s, it) => s + Math.round((Number(it.amount) || 0) * 100), 0);
    if (sumCents === 0) {
      // Keine Differenz: direkt ohne Differenzbeleg ausgleichen
      const itemIds = items.flatMap(it => Array.isArray(it.itemIds) ? it.itemIds : [it.id]).filter(Boolean);
      const docIds = items.map(it => it.docId).filter(Boolean);
      return { ...(await this.clearLineItems({ itemIds, docIds, onRetry })), diffDocId: null, differenceAmount: 0 };
    }

    const diffItemAmt = -sumCents / 100;   // Ausgleichszeile auf Verrechnungskonto (z. B. -6,10 auf 1900)
    const diffOffsetAmt = sumCents / 100;  // Gegenzeile auf Aufwandskonto (z. B. +6,10 auf 4510)
    const absDiff = Math.abs(sumCents) / 100;
    const effDate = postingDate || new Date().toISOString().slice(0, 10);
    const cleanDesc = String(description || 'Trinkgeld / Differenz').trim() || 'Trinkgeld / Differenz';

    const docItems = [
      {
        account_id: String(clearingAccountId || '1900'),
        amount: diffItemAmt,
        description: cleanDesc
      },
      {
        account_id: String(offsetAccountId || '4510'),
        amount: diffOffsetAmt,
        description: cleanDesc
      }
    ];

    const { data: diffDocId, error: postErr } = await callWithRetry(
      () => this.sb.rpc('fin_post_document', {
        p_doc_date: effDate,
        p_posting_date: effDate,
        p_merchant_id: merchantId || null,
        p_total_amount: absDiff,
        p_status: 'cleared',
        p_source: 'manual_clearing_diff',
        p_raw_hash: null,
        p_ember_receipt_id: null,
        p_items: docItems
      }),
      { timeoutMs: 15000, retries: 1, label: 'Differenzbeleg buchen', onRetry }
    );
    if (postErr) throw postErr;

    // Optionales Kontierungsobjekt auf die Gegenkonto-Position (Index 1) setzen
    if (costObjectId && diffDocId) {
      try {
        await this.applyCostObjects(diffDocId, [{ cost_object_id: costObjectId }]);
      } catch (e) {
        diag.add('CO-Zuordnung für Differenzbeleg fehlgeschlagen: ' + (e.message || e));
      }
    }

    // Neue Verrechnungskonto-Zeilen-ID ermitteln
    const { data: diffDocItems, error: readErr } = await callWithRetry(
      () => this.sb
        .from('fin_document_items')
        .select('id, account_id, line_no')
        .eq('document_id', diffDocId),
      { timeoutMs: 12000, retries: 1, label: 'Differenzzeile lesen', onRetry }
    );
    if (readErr) throw readErr;

    const clearingLine = (diffDocItems || []).find(it => String(it.account_id) === String(clearingAccountId || '1900'));
    const origItemIds = items.flatMap(it => Array.isArray(it.itemIds) ? it.itemIds : [it.id]).filter(Boolean);
    const allItemIds = [...origItemIds, ...(clearingLine?.id ? [clearingLine.id] : [])];
    const allDocIds = [...items.map(it => it.docId).filter(Boolean), diffDocId];

    const cleared = await this.clearLineItems({ itemIds: allItemIds, docIds: allDocIds, onRetry });
    return {
      ...cleared,
      diffDocId,
      differenceAmount: diffOffsetAmt
    };
  }

  /**
   * 3f. Ausgleich auf Positionsebene aufheben (analog SAP FBRA).
   * Setzt clearing_id = NULL und cleared_at = NULL auf allen Zeilen derselben clearing_id,
   * ohne Belege zu löschen oder zu stornieren.
   */
  async resetLineItemClearing({ clearingId, onRetry = null } = {}) {
    if (!clearingId) throw new Error('Ausgleichs-ID (clearing_id) fehlt.');
    const { data: linkedItems, error: qErr } = await callWithRetry(
      () => this.sb
        .from('fin_document_items')
        .select('id, document_id, account_id, amount')
        .eq('clearing_id', clearingId),
      { timeoutMs: 12000, retries: 1, label: 'Ausgleichsgruppe laden', onRetry }
    );
    if (qErr) throw qErr;
    if (!linkedItems?.length) return { clearingId, itemIds: [], docIds: [], diffDocIds: [] };

    const itemIds = linkedItems.map(it => it.id);
    const docIds = [...new Set(linkedItems.map(it => String(it.document_id)).filter(Boolean))];

    const { error: resetErr } = await callWithRetry(
      () => this.sb
        .from('fin_document_items')
        .update({ clearing_id: null, cleared_at: null })
        .eq('clearing_id', clearingId),
      { timeoutMs: 12000, retries: 1, label: 'Ausgleich aufheben', onRetry }
    );
    if (resetErr) throw resetErr;

    // Betroffene Belege auf 'open' zurücksetzen (nicht Differenzbelege / nicht stornierte)
    const diffDocIds = [];
    for (const docId of docIds) {
      try {
        const { data: docRow } = await this.sb
          .from('fin_documents')
          .select('id, status, source')
          .eq('id', docId)
          .single();
        if (!docRow || docRow.status === 'reversed') continue;
        if (docRow.source === 'manual_clearing_diff') {
          diffDocIds.push(String(docRow.id));
          continue;
        }
        if (docRow.status === 'cleared') {
          await this.sb.from('fin_documents').update({ status: 'open' }).eq('id', docId).neq('status', 'reversed').is('reversed_by_doc_id', null);
        }
      } catch { /* non-fatal */ }
    }

    return { clearingId, itemIds, docIds, diffDocIds };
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

  /**
   * 4. Eingangsrechnung als offenen Beleg / Verbindlichkeit buchen (Soll Sachkonto / Haben Verbindlichkeit).
   * Aufwendungen (4xxx) und Kostenstellen werden hier einmalig erfasst; der spätere Zahlungsausgleich
   * bucht nur Verbindlichkeit gegen Bank (keine Doppelzählung in GuV/CO).
   */
  async postInvoiceDocument({
    vendorName,
    vendorIban = null,
    paymentReference = null,
    invoiceNumber = null,
    invoiceDate,
    dueDate = null,
    totalAmount,
    currency = 'EUR',
    taxAmount = null,
    glAccountId = null,
    payableAccountId = '2120',
    costObjectId = null,
    accrualMonths = 1,
    splits = null,
    lineItems = [],
    confidence = null,
    notes = null,
    dmsRef = null,
    onRetry = null
  }) {
    const amt = Math.round(Math.abs(Number(totalAmount || 0)) * 100) / 100;
    if (!(amt > 0)) throw new Error('Rechnungsbetrag muss größer als 0 sein.');
    if (!invoiceDate) throw new Error('Bitte ein Rechnungsdatum angeben.');

    const rawSplits = Array.isArray(splits) && splits.length > 0
      ? splits
      : [{ glAccountId, amount: amt, costObjectId, accrualMonths, description: '' }];

    const normalizedSplits = [];
    let splitSumCents = 0;
    for (let i = 0; i < rawSplits.length; i++) {
      const sp = rawSplits[i] || {};
      const accId = String(sp.glAccountId ?? sp.account_id ?? '').trim();
      const spAmt = Math.round(Number(sp.amount || 0) * 100) / 100;
      if (!accId) throw new Error(`Zeile ${i + 1}: Bitte ein bebuchbares Sachkonto auswählen.`);
      if (globalThis.FinInvoices && globalThis.FinInvoices.FALLBACK_SUMMARY_ACCOUNTS?.has(accId)) {
        throw new Error(`Zeile ${i + 1}: Konto ${accId} ist ein Sammelkonto und darf nicht direkt bebucht werden.`);
      }
      if (!(spAmt > 0)) throw new Error(`Zeile ${i + 1}: Betrag muss größer als 0 sein.`);
      splitSumCents += Math.round(spAmt * 100);
      normalizedSplits.push({
        glAccountId: accId,
        amount: spAmt,
        costObjectId: sp.costObjectId ?? sp.cost_object_id ?? null,
        accrualMonths: Math.max(1, Math.trunc(Number(sp.accrualMonths ?? sp.accrual_months ?? 1))),
        description: String(sp.description ?? sp.note ?? '').trim()
      });
    }
    const totalCents = Math.round(amt * 100);
    if (Math.abs(totalCents - splitSumCents) !== 0) {
      const diff = ((totalCents - splitSumCents) / 100).toFixed(2).replace('.', ',');
      throw new Error(`Kontierungssplit ist nicht ausgeglichen (Differenz: ${diff} €).`);
    }

    const primaryGlAccountId = normalizedSplits[0].glAccountId;
    const primaryCostObjectId = normalizedSplits[0].costObjectId || null;
    await this.assertPeriodOpen(invoiceDate, onRetry);

    const inFlightKey = [
      String(vendorName || '').trim().toLowerCase(),
      String(invoiceNumber || '').trim().toLowerCase(),
      String(invoiceDate || ''),
      amt.toFixed(2),
      normalizedSplits.map((sp) => `${sp.glAccountId}:${sp.amount.toFixed(2)}`).join(',')
    ].join('|');
    if (!this._postingInvoiceKeys) this._postingInvoiceKeys = new Set();
    if (this._postingInvoiceKeys.has(inFlightKey)) {
      throw new Error('Diese Eingangsrechnung wird gerade bereits gebucht.');
    }
    this._postingInvoiceKeys.add(inFlightKey);
    try {

    const merchant = vendorName ? await this.upsertMerchant(vendorName, onRetry) : null;
    const descBase = [vendorName, invoiceNumber ? `Rechnung ${invoiceNumber}` : null].filter(Boolean).join(' · ') || 'Eingangsrechnung';
    const items = [
      {
        account_id: String(payableAccountId || '2120'),
        amount: -amt,
        description: `Verbindlichkeit: ${descBase}`
      },
      ...normalizedSplits.map((sp) => ({
        account_id: sp.glAccountId,
        amount: sp.amount,
        description: sp.description ? `${descBase} – ${sp.description}` : descBase
      }))
    ];

    const { data: docId, error } = await callWithRetry(
      () => this.sb.rpc('fin_post_document', {
        p_doc_date: invoiceDate,
        p_posting_date: invoiceDate,
        p_merchant_id: merchant ? merchant.id : null,
        p_total_amount: amt,
        p_status: 'cleared',
        p_source: 'manual',
        p_raw_hash: null,
        p_ember_receipt_id: null,
        p_items: items
      }),
      { timeoutMs: 25000, retries: 0, label: 'Eingangsrechnung buchen', onRetry }
    );
    if (error) throw error;

    if (notes && String(notes).trim()) {
      await this.updateDocumentNotes(docId, notes);
    }

    const coSpecs = normalizedSplits.map((sp) => ({
      cost_object_id: sp.costObjectId || null,
      accrual_months: sp.accrualMonths || 1
    }));
    if (coSpecs.some((c) => c.cost_object_id || c.accrual_months > 1)) {
      await this.applyCostObjects(docId, coSpecs);
    }
    if (dmsRef) {
      await this.updateDocumentDmsRef(docId, dmsRef);
    }

    const invLineItems = (Array.isArray(lineItems) && lineItems.length > 0)
      ? lineItems
      : (normalizedSplits.length > 1
          ? normalizedSplits.map((sp) => ({
              description: sp.description || `Konto ${sp.glAccountId}`,
              quantity: 1,
              unit_price: sp.amount,
              total_price: sp.amount,
              gl_account_id: sp.glAccountId,
              cost_object_id: sp.costObjectId || null
            }))
          : []);

    const invPayload = {
      document_id: docId,
      vendor_name: String(vendorName || '').trim() || 'Unbekannter Lieferant',
      vendor_iban: vendorIban || null,
      payment_reference: paymentReference || null,
      invoice_number: invoiceNumber || null,
      invoice_date: invoiceDate,
      due_date: dueDate || null,
      total_amount: amt,
      open_amount: amt,
      currency: String(currency || 'EUR').toUpperCase(),
      tax_amount: taxAmount != null ? Math.round(Number(taxAmount) * 100) / 100 : null,
      clearing_status: 'open',
      payable_account_id: String(payableAccountId || '2120'),
      gl_account_id: primaryGlAccountId,
      cost_object_id: primaryCostObjectId,
      line_items: invLineItems,
      confidence: confidence != null ? Number(confidence) : null,
      notes: notes || null,
      dms_ref: dmsRef || null
    };

    const { data: invRow, error: invErr } = await callWithRetry(
      () => this.sb.from('fin_invoices').insert(invPayload).select().single(),
      { timeoutMs: 15000, retries: 0, label: 'Offenen Rechnungsbeleg speichern', onRetry }
    );
    if (invErr) throw invErr;

    return { docId, invoice: invRow };
    } finally {
      this._postingInvoiceKeys.delete(inFlightKey);
    }
  }

  /**
   * 5. Offene Eingangsrechnung gegen Zahlungskonto (oder bestehenden Bankbeleg) ausgleichen.
   * Bucht ausschließlich Soll Verbindlichkeit (2120/2100) / Haben Zahlungskonto -> keine Doppelzählung in GuV/CO.
   */
  async clearInvoiceWithPayment({
    invoice,
    bankAccountId,
    amount,
    clearingDate,
    rawHash = null,
    bankDocumentId = null,
    matchScore = null,
    matchDetails = null,
    notes = null,
    onRetry = null
  }) {
    if (!invoice?.id) throw new Error('Ungültiger Rechnungsbeleg.');
    const openAmt = Math.round(Number(invoice.open_amount ?? invoice.total_amount ?? 0) * 100) / 100;
    const payAmt = Math.round(Math.abs(Number(amount || 0)) * 100) / 100;
    if (!(payAmt > 0)) throw new Error('Ausgleichsbetrag muss größer als 0 sein.');
    if (openAmt <= 0.005) throw new Error('Rechnung ist bereits vollständig ausgeglichen.');

    const payableAccId = String(invoice.payable_account_id || '2120');
    const desc = [
      'Ausgleich Rechnung',
      invoice.invoice_number || null,
      invoice.vendor_name || null
    ].filter(Boolean).join(' · ');

    let clearingDocId = null;

    if (bankDocumentId) {
      const { data: origDoc, error: fetchErr } = await callWithRetry(
        () => this.sb.from('fin_documents').select('*, fin_document_items(*)').eq('id', bankDocumentId).single(),
        { timeoutMs: 12000, retries: 1, label: 'Bankbeleg für Ausgleich laden', onRetry }
      );
      if (fetchErr) throw fetchErr;
      const bankItem = (origDoc?.fin_document_items || []).find((it) => Number(it.amount) < 0)
        || (origDoc?.fin_document_items || [])[0];
      if (!bankItem) throw new Error('Bankzeile im verknüpften Beleg nicht gefunden.');
      const newDocId = await this.reclassifyOrSplitDocument(
        origDoc.id,
        bankItem.account_id,
        Number(bankItem.amount),
        [{ account_id: payableAccId, amount: Math.abs(Number(bankItem.amount)), description: desc }],
        { notes: notes || origDoc.notes || desc }
      );
      clearingDocId = newDocId || null;
    } else {
      if (!bankAccountId) throw new Error('Bitte ein Zahlungskonto für den Ausgleich wählen.');
      const merchant = invoice.vendor_name ? await this.upsertMerchant(invoice.vendor_name, onRetry) : null;
      const items = [
        { account_id: bankAccountId, amount: -payAmt, description: desc },
        { account_id: payableAccId, amount: payAmt, description: desc }
      ];
      const { data: docId, error } = await callWithRetry(
        () => this.sb.rpc('fin_post_document', {
          p_doc_date: clearingDate,
          p_posting_date: clearingDate,
          p_merchant_id: merchant ? merchant.id : null,
          p_total_amount: payAmt,
          p_status: 'cleared',
          p_source: rawHash ? 'bank_import' : 'manual',
          p_raw_hash: rawHash,
          p_ember_receipt_id: null,
          p_items: items
        }),
        { timeoutMs: 15000, retries: 2, label: 'Rechnungsausgleich buchen', onRetry }
      );
      if (error) throw error;
      if (notes && String(notes).trim()) {
        await this.updateDocumentNotes(docId, notes);
      }
      clearingDocId = docId;
    }

    const appliedAmt = Math.min(openAmt, payAmt);
    const newOpen = Math.max(0, Math.round((openAmt - appliedAmt) * 100) / 100);
    const nextStatus = newOpen <= 0.01 ? 'cleared' : 'partially_cleared';

    const { data: clrRow, error: clrErr } = await callWithRetry(
      () => this.sb.from('fin_invoice_clearings').insert({
        invoice_id: invoice.id,
        clearing_document_id: clearingDocId,
        bank_document_id: bankDocumentId || null,
        amount: appliedAmt,
        clearing_date: clearingDate,
        match_score: matchScore != null ? Math.round(Number(matchScore)) : null,
        match_details: matchDetails || null,
        is_reversed: false
      }).select().single(),
      { timeoutMs: 12000, retries: 1, label: 'Ausgleichszuordnung speichern', onRetry }
    );
    if (clrErr) throw clrErr;

    const { error: upErr } = await callWithRetry(
      () => this.sb.from('fin_invoices').update({
        open_amount: newOpen <= 0.01 ? 0 : newOpen,
        clearing_status: nextStatus,
        updated_at: new Date().toISOString()
      }).eq('id', invoice.id),
      { timeoutMs: 12000, retries: 1, label: 'Rechnungsstatus aktualisieren', onRetry }
    );
    if (upErr) throw upErr;

    return {
      clearingDocId,
      clearing: clrRow,
      openAmount: newOpen <= 0.01 ? 0 : newOpen,
      clearingStatus: nextStatus
    };
  }

  /**
   * 6. Ausgleich einer Eingangsrechnung stornieren / lösen und offenen Restbetrag wiederherstellen.
   */
  async reverseInvoiceClearing({ clearing, invoice, onRetry = null }) {
    if (!clearing?.id || !invoice?.id) throw new Error('Ungültige Ausgleichszuordnung.');
    if (clearing.is_reversed) return { openAmount: invoice.open_amount, clearingStatus: invoice.clearing_status };

    if (clearing.clearing_document_id) {
      const { error: revErr } = await callWithRetry(
        () => this.sb.rpc('fin_reverse_document', { p_doc_id: clearing.clearing_document_id }),
        { timeoutMs: 15000, retries: 1, label: 'Ausgleichsbeleg stornieren', onRetry }
      );
      if (revErr && !/bereits storniert|already reversed/i.test(String(revErr.message || ''))) {
        throw revErr;
      }
    }

    const { error: clrUpErr } = await callWithRetry(
      () => this.sb.from('fin_invoice_clearings')
        .update({ is_reversed: true, reversed_at: new Date().toISOString() })
        .eq('id', clearing.id),
      { timeoutMs: 12000, retries: 1, label: 'Ausgleich als gelöst markieren', onRetry }
    );
    if (clrUpErr) throw clrUpErr;

    const totalAmt = Math.round(Number(invoice.total_amount || 0) * 100) / 100;
    const restoredOpen = Math.min(totalAmt, Math.round((Number(invoice.open_amount || 0) + Number(clearing.amount || 0)) * 100) / 100);
    const nextStatus = restoredOpen >= totalAmt - 0.01 ? 'open' : 'partially_cleared';

    const { error: invUpErr } = await callWithRetry(
      () => this.sb.from('fin_invoices').update({
        open_amount: restoredOpen,
        clearing_status: nextStatus,
        updated_at: new Date().toISOString()
      }).eq('id', invoice.id),
      { timeoutMs: 12000, retries: 1, label: 'Offenen Rechnungsbetrag wiederherstellen', onRetry }
    );
    if (invUpErr) throw invUpErr;

    return { openAmount: restoredOpen, clearingStatus: nextStatus };
  }

  /**
   * 7. Offene Eingangsrechnung inkl. Hauptbuch-Beleg stornieren.
   */
  async reverseInvoice({ invoice, onRetry = null }) {
    if (!invoice?.id) throw new Error('Ungültiger Rechnungsbeleg.');
    if (invoice.clearing_status === 'reversed') return;

    if (invoice.document_id) {
      const { error: revErr } = await callWithRetry(
        () => this.sb.rpc('fin_reverse_document', { p_doc_id: invoice.document_id }),
        { timeoutMs: 15000, retries: 1, label: 'Rechnungsbeleg stornieren', onRetry }
      );
      if (revErr && !/bereits storniert|already reversed/i.test(String(revErr.message || ''))) {
        throw revErr;
      }
    }

    const { error: upErr } = await callWithRetry(
      () => this.sb.from('fin_invoices').update({
        clearing_status: 'reversed',
        open_amount: 0,
        updated_at: new Date().toISOString()
      }).eq('id', invoice.id),
      { timeoutMs: 12000, retries: 1, label: 'Rechnungsstatus auf storniert setzen', onRetry }
    );
    if (upErr) throw upErr;
  }

  /**
   * 8. Manuelle Buchung erfassen („FB50“-Dialog): Soll (positiv) an Haben (negativ).
   *    Optional mit Ember-Referenz & automatischem Status-Sync zurück in fuel_sync.
   */
  async postManualDocument({
    postingDate,
    docDate = null,
    counterparty,
    purpose,
    debitAccountId,
    creditAccountId,
    amount,
    costObjectId = null,
    accrualMonths = 1,
    emberRef = null,
    syncEmber = false,
    onRetry = null
  }) {
    const pDate = String(postingDate || '').trim();
    const dDate = String(docDate || pDate).trim();
    const cp = String(counterparty || '').trim();
    const desc = String(purpose || '').trim();
    const debitAcc = String(debitAccountId || '').trim();
    const creditAcc = String(creditAccountId || '').trim();
    const amt = Math.round(Number(amount) * 100) / 100;

    if (!/^\d{4}-\d{2}-\d{2}$/.test(pDate)) throw new Error('Bitte ein gültiges Buchungsdatum angeben.');
    if (!cp) throw new Error('Bitte einen Geschäftspartner / Empfänger angeben.');
    if (!desc) throw new Error('Bitte einen Verwendungszweck / Buchungstext angeben.');
    if (!debitAcc || !creditAcc) throw new Error('Bitte Konto (Soll) und Gegenkonto (Haben) auswählen.');
    if (debitAcc === creditAcc) throw new Error('Konto (Soll) und Gegenkonto (Haben) dürfen nicht identisch sein.');
    if (!Number.isFinite(amt) || amt <= 0) throw new Error('Der Betrag muss größer als 0,00 € sein.');
    await this.assertPeriodOpen(pDate, onRetry);

    const merchant = await this.upsertMerchant(cp, onRetry);
    const hasEmberRef = Boolean(emberRef && (emberRef.origDocId || emberRef.emberReceiptId || emberRef.purchaseId || emberRef.rawHash || emberRef.documentKey));
    const isOpenClearing = debitAcc === '4990' || creditAcc === '4990' || debitAcc === '1900' || creditAcc === '1900';
    const docStatus = isOpenClearing ? 'open' : 'cleared';
    const docSource = hasEmberRef && syncEmber ? 'ember_receipt' : 'manual';

    const items = [
      {
        account_id: debitAcc,
        amount: amt,
        description: desc
      },
      {
        account_id: creditAcc,
        amount: -amt,
        description: desc
      }
    ];

    const { data: docId, error } = await callWithRetry(
      () => this.sb.rpc('fin_post_document', {
        p_doc_date: dDate,
        p_posting_date: pDate,
        p_merchant_id: merchant?.id || null,
        p_total_amount: amt,
        p_status: docStatus,
        p_source: docSource,
        p_raw_hash: null,
        p_ember_receipt_id: hasEmberRef ? (emberRef.emberReceiptId || null) : null,
        p_items: items
      }),
      { timeoutMs: 15000, retries: 0, label: 'Manuelle Buchung speichern', onRetry }
    );
    if (error) throw error;

    // CO-Kontierung auf die Erfolgszeile (3xxx/4xxx) legen, sonst auf die Soll-Zeile.
    let coError = null;
    if (docId && (costObjectId || (accrualMonths || 1) > 1)) {
      try {
        const isPnL = (acc) => /^[34]/.test(String(acc || ''));
        const targetIndex = isPnL(debitAcc) ? 0 : (isPnL(creditAcc) ? 1 : 0);
        const { data: docRow, error: readErr } = await callWithRetry(
          () => this.sb.from('fin_documents').select('id, fin_document_items ( id, line_no )').eq('id', docId).single(),
          { timeoutMs: 12000, retries: 1, label: 'Positionen lesen', onRetry }
        );
        if (readErr) throw readErr;
        const sortedItems = [...(docRow?.fin_document_items || [])].sort((a, b) => a.line_no - b.line_no);
        const targetItem = sortedItems[targetIndex] || sortedItems[0];
        if (targetItem) {
          const { error: upErr } = await callWithRetry(
            () => this.sb.from('fin_document_items')
              .update({ cost_object_id: costObjectId || null, accrual_months: Math.max(1, Number(accrualMonths) || 1) })
              .eq('id', targetItem.id),
            { timeoutMs: 12000, retries: 1, label: 'Kontierung setzen', onRetry }
          );
          if (upErr) throw upErr;
        }
      } catch (e) {
        coError = e?.message || String(e);
      }
    }

    let emberSync = null;
    if (hasEmberRef && syncEmber && docId) {
      emberSync = await this.syncEmberReceiptStatus({
        origDocId: emberRef.origDocId || null,
        newDocId: docId,
        newStatus: docStatus,
        emberReceiptId: emberRef.emberReceiptId || null,
        purchaseId: emberRef.purchaseId || null,
        rawHash: emberRef.rawHash || null,
        documentKey: emberRef.documentKey || null,
        onRetry
      });
    }

    return { docId, status: docStatus, source: docSource, coError, emberSync };
  }

  /**
   * 9. Synchronisiert den Status eines neu gebuchten Ember-Bons zurück nach fuel_sync.payload.purchases[].
   *    So verschwindet in ember das Badge „Reversed (Stash)“ und finDocId zeigt auf die neue aktive Buchung.
   */
  async syncEmberReceiptStatus({
    origDocId = null,
    newDocId,
    newStatus = 'open',
    emberReceiptId = null,
    purchaseId = null,
    rawHash = null,
    documentKey = null,
    onRetry = null
  }) {
    if (!newDocId) return { ok: false, reason: 'Keine neue Beleg-ID vorhanden.' };
    if (typeof this.sb?.from !== 'function') return { ok: false, reason: 'Datenbank-Client nicht verfügbar.' };

    try {
      const { data: rows, error } = await callWithRetry(
        () => this.sb.from('fuel_sync').select('sync_key, payload, updated_at').limit(5),
        { timeoutMs: 12000, retries: 1, label: 'Ember-Daten lesen', onRetry }
      );
      if (error) return { ok: false, reason: error.message || 'Zugriff auf fuel_sync fehlgeschlagen.' };
      if (!Array.isArray(rows) || !rows.length) {
        return { ok: false, reason: 'Kein verknüpfter Ember-Datensatz (fuel_sync) gefunden.' };
      }

      const normOrig = origDocId ? String(origDocId) : '';
      const normRec = emberReceiptId ? String(emberReceiptId) : '';
      const normPur = purchaseId ? String(purchaseId) : '';
      const normRaw = rawHash ? String(rawHash) : '';
      const normKey = documentKey ? String(documentKey) : '';
      const nowIso = new Date().toISOString();

      for (const row of rows) {
        const payload = row?.payload;
        if (!payload || !Array.isArray(payload.purchases)) continue;
        const idx = payload.purchases.findIndex(p => {
          if (!p) return false;
          const pId = String(p.id || '');
          const pDoc = String(p.finDocId || '');
          if (normOrig && pDoc && pDoc === normOrig) return true;
          if (normPur && pId && pId === normPur) return true;
          if (normRec && pId && pId === normRec) return true;
          if (normRaw && pId && ('ember:' + pId) === normRaw) return true;
          if (normKey && pId && ('ember:' + pId) === normKey) return true;
          return false;
        });
        if (idx === -1) continue;

        const nextPurchases = payload.purchases.slice();
        nextPurchases[idx] = {
          ...nextPurchases[idx],
          finDocId: String(newDocId),
          finStatus: String(newStatus || 'open'),
          finStatusAt: nowIso
        };
        const nextPayload = {
          ...payload,
          purchases: nextPurchases,
          ...(payload._updatedAt !== undefined ? { _updatedAt: nowIso } : {})
        };

        const { error: upErr } = await callWithRetry(
          () => this.sb.from('fuel_sync')
            .update({ payload: nextPayload, updated_at: nowIso })
            .eq('sync_key', row.sync_key),
          { timeoutMs: 12000, retries: 1, label: 'Ember-Status aktualisieren', onRetry }
        );
        if (upErr) return { ok: false, reason: upErr.message || 'Update in fuel_sync fehlgeschlagen.' };
        return { ok: true, purchaseId: nextPurchases[idx].id || null, syncKey: row.sync_key };
      }

      return { ok: false, reason: 'Zugehöriger Ember-Bon wurde in fuel_sync nicht gefunden.' };
    } catch (e) {
      return { ok: false, reason: e?.message || String(e) };
    }
  }
}
