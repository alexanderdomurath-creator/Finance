// Stash: DOM-freie Eingangsrechnungs-Logik (JSON-Schema, Gemini-Vision-Prompt, Validierung & CSV-Matching-Scoring)
// Im Browser global `FinInvoices`, in Node per require('./invoices.js').
(function (root) {
  'use strict';

  const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

  // Bekannte Sammelkonten (nur Fallback, falls keine vollständige Kontenliste übergeben wird)
  const FALLBACK_SUMMARY_ACCOUNTS = new Set([
    '1000', '1100', '1300', '1400', '1500',
    '2000', '2100',
    '4300', '4400', '4500', '4600', '4700'
  ]);

  /**
   * Strikte JSON-Schema-Definition für Gemini Vision (`responseSchema`).
   */
  const INVOICE_GEMINI_SCHEMA = {
    type: 'OBJECT',
    properties: {
      vendor_name: { type: 'STRING', nullable: true },
      vendor_iban: { type: 'STRING', nullable: true },
      payment_reference: { type: 'STRING', nullable: true },
      invoice_number: { type: 'STRING', nullable: true },
      invoice_date: { type: 'STRING', nullable: true },
      due_date: { type: 'STRING', nullable: true },
      total_amount: { type: 'NUMBER', nullable: true },
      currency: { type: 'STRING' },
      tax_amount: { type: 'NUMBER', nullable: true },
      suggested_gl_account: { type: 'STRING', nullable: true },
      suggested_cost_center: { type: 'STRING', nullable: true },
      suggested_internal_order: { type: 'STRING', nullable: true },
      line_items: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            description: { type: 'STRING' },
            quantity: { type: 'NUMBER', nullable: true },
            unit_price: { type: 'NUMBER', nullable: true },
            total_price: { type: 'NUMBER', nullable: true }
          },
          required: ['description']
        }
      },
      confidence: { type: 'NUMBER' },
      notes: { type: 'STRING', nullable: true }
    },
    required: ['vendor_name', 'total_amount', 'currency', 'line_items', 'confidence']
  };

  /**
   * Liefert alle Sammelkonten-IDs (Konten, die explizit als Parent/Summary markiert sind
   * oder auf die mindestens ein anderes Konto per parent_id zeigt).
   * Nur wenn keine Kontenliste mit Struktur vorliegt, greift FALLBACK_SUMMARY_ACCOUNTS.
   */
  function getSummaryAccountIds(accounts = []) {
    const list = Array.isArray(accounts) ? accounts : [];
    const sumIds = new Set();
    for (const a of list) {
      if (!a) continue;
      if (a.parent_id) sumIds.add(String(a.parent_id));
      if (a.is_summary === true || a.allow_direct_posting === false) {
        if (a.id != null) sumIds.add(String(a.id));
      }
    }
    if (list.length === 0) {
      return new Set(FALLBACK_SUMMARY_ACCOUNTS);
    }
    return sumIds;
  }

  /**
   * Prüft, ob ein Konto ein Sammelkonto ist (explizit markiert oder hat Unterkonten).
   */
  function isSummaryAccount(accountId, accounts = [], precomputedSumIds = null) {
    const id = String(accountId || '').trim();
    if (!id) return false;
    const sumIds = precomputedSumIds || getSummaryAccountIds(accounts);
    return sumIds.has(id);
  }

  /**
   * Prüft, ob ein Sachkonto für Eingangsrechnungen direkt bebuchbar ist (1xxx/4xxx, kein Sammelkonto, nicht 4990).
   */
  function isBookableInvoiceGlAccount(accountId, accounts = []) {
    const id = String(accountId || '').trim();
    if (!/^[14]\d{3}$/.test(id)) return false;
    if (id === '4990') return false;
    if (isSummaryAccount(id, accounts)) return false;
    if (Array.isArray(accounts) && accounts.length > 0) {
      const acc = accounts.find((a) => String(a.id) === id);
      if (!acc || acc.is_active === false) return false;
    }
    return true;
  }

  /**
   * Ermittelt das bebuchbare Verbindlichkeitskonto (bevorzugt 2120 Sonstige Verbindlichkeiten unter 2100,
   * niemals ein Sammelkonto).
   */
  function resolvePayableAccountId(accounts = []) {
    const list = Array.isArray(accounts) ? accounts : [];
    const sumIds = getSummaryAccountIds(list);
    const active = list.filter((a) => a && a.is_active !== false);
    const acc2120 = active.find((a) => String(a.id) === '2120' && !sumIds.has('2120'));
    if (acc2120) return '2120';
    const acc2100 = active.find((a) => String(a.id) === '2100' && !sumIds.has('2100'));
    if (acc2100) return '2100';
    const other21 = active.find((a) => /^21\d{2}$/.test(String(a.id)) && String(a.id) !== '2110' && !sumIds.has(String(a.id)));
    if (other21) return String(other21.id);
    return list.length === 0 ? '2120' : '2120';
  }

  /**
   * Normalisiert Zahlenwerte aus DE/EN-Strings (z. B. "1.234,56 €" -> 1234.56).
   */
  function normalizeNumber(val, { allowZero = false, allowNegative = false } = {}) {
    if (val === null || val === undefined || val === '') return null;
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) return null;
      if (!allowNegative && val < 0) return null;
      if (!allowZero && val === 0) return null;
      return r2(val);
    }
    let s = String(val).trim().replace(/[€$£CHF\s\u00A0]/gi, '');
    if (!s) return null;
    // Deutsches Format: 1.234,56 -> 1234.56
    if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else if (/^-?\d+,\d+$/.test(s)) {
      s = s.replace(',', '.');
    } else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) {
      s = s.replace(/,/g, '');
    }
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    if (!allowNegative && n < 0) return null;
    if (!allowZero && n === 0) return null;
    return r2(n);
  }

  /**
   * Normalisiert Datumsstrings (YYYY-MM-DD oder DD.MM.YYYY) auf YYYY-MM-DD.
   */
  function normalizeDate(val) {
    if (!val) return null;
    const s = String(val).trim();
    let y, m, d;
    const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    const de = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})/);
    if (iso) {
      y = Number(iso[1]);
      m = Number(iso[2]);
      d = Number(iso[3]);
    } else if (de) {
      d = Number(de[1]);
      m = Number(de[2]);
      y = Number(de[3]);
      if (y < 100) y += 2000;
    } else {
      return null;
    }
    if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  /**
   * Normalisiert eine IBAN (Großbuchstaben, ohne Leerzeichen, einfache Strukturprüfung).
   */
  function normalizeIban(val) {
    if (!val) return null;
    const s = String(val).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return null;
    return s;
  }

  function cleanStr(val) {
    if (val === null || val === undefined) return null;
    const s = String(val).trim();
    return s ? s : null;
  }

  /**
   * Extrahiert alle IBAN-Kandidaten aus einem Freitext (z. B. Verwendungszweck).
   */
  function extractIbansFromText(text) {
    if (!text) return [];
    const upper = String(text).toUpperCase();
    const matches = upper.match(/\b[A-Z]{2}\d{2}(?:[A-Z0-9]{11,30}|(?:[ \t][A-Z0-9]{4}){2,7}(?:[ \t][A-Z0-9]{1,4})?)\b/g) || [];
    return [...new Set(matches.map((m) => m.replace(/\s+/g, '')).filter((m) => /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(m)))];
  }

  /**
   * Entfernt Markdown-Code-Fences und parst KI-JSON robust.
   */
  function extractJsonObject(raw) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    const text = String(raw || '').trim();
    if (!text) throw new Error('Leere KI-Antwort erhalten.');
    const noFence = text.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
    const start = noFence.indexOf('{');
    const end = noFence.lastIndexOf('}');
    const slice = (start >= 0 && end > start ? noFence.slice(start, end + 1) : noFence)
      .replace(/,\s*([}\]])/g, '$1');
    return JSON.parse(slice);
  }

  /**
   * Validiert und normalisiert die Gemini-Vision-Antwort strikt gegen das Rechnungsschema.
   */
  function parseAndValidateInvoiceJson(raw, { accounts = [], costObjects = [] } = {}) {
    const obj = extractJsonObject(raw);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      throw new Error('KI-Antwort ist kein gültiges JSON-Objekt.');
    }

    let suggestedGl = cleanStr(obj.suggested_gl_account);
    if (suggestedGl) {
      const m = suggestedGl.match(/\b([14]\d{3})\b/);
      suggestedGl = m ? m[1] : null;
      if (suggestedGl && !isBookableInvoiceGlAccount(suggestedGl, accounts)) {
        suggestedGl = null;
      }
    }

    const rawCc = cleanStr(obj.suggested_cost_center);
    let suggestedCc = rawCc;
    if (suggestedCc && Array.isArray(costObjects) && costObjects.length > 0) {
      const ccMatch = costObjects.find((c) =>
        c.type === 'COST_CENTER' &&
        (String(c.code).toLowerCase() === suggestedCc.toLowerCase() ||
         String(c.code).startsWith(suggestedCc) ||
         String(c.name).toLowerCase() === suggestedCc.toLowerCase())
      );
      suggestedCc = ccMatch ? ccMatch.code : suggestedCc;
    }

    const rawIo = cleanStr(obj.suggested_internal_order);
    let suggestedIo = rawIo;
    if (suggestedIo && Array.isArray(costObjects) && costObjects.length > 0) {
      const ioMatch = costObjects.find((c) =>
        c.type === 'INTERNAL_ORDER' &&
        (String(c.code).toLowerCase() === suggestedIo.toLowerCase() ||
         String(c.name).toLowerCase() === suggestedIo.toLowerCase())
      );
      suggestedIo = ioMatch ? ioMatch.code : suggestedIo;
    }

    const rawItems = Array.isArray(obj.line_items) ? obj.line_items : [];
    const lineItems = rawItems
      .filter((it) => it && typeof it === 'object')
      .map((it) => ({
        description: cleanStr(it.description) || 'Position',
        quantity: normalizeNumber(it.quantity, { allowZero: true, allowNegative: false }),
        unit_price: normalizeNumber(it.unit_price, { allowZero: true, allowNegative: true }),
        total_price: normalizeNumber(it.total_price, { allowZero: true, allowNegative: true })
      }))
      .slice(0, 100);

    const confRaw = Number(obj.confidence);
    const confidence = Number.isFinite(confRaw)
      ? Math.max(0, Math.min(1, Math.round(confRaw * 1000) / 1000))
      : 0.5;

    const currencyRaw = cleanStr(obj.currency);
    const currency = currencyRaw ? currencyRaw.toUpperCase().slice(0, 8) : 'EUR';

    return {
      vendor_name: cleanStr(obj.vendor_name),
      vendor_iban: normalizeIban(obj.vendor_iban),
      payment_reference: cleanStr(obj.payment_reference),
      invoice_number: cleanStr(obj.invoice_number),
      invoice_date: normalizeDate(obj.invoice_date),
      due_date: normalizeDate(obj.due_date),
      total_amount: normalizeNumber(obj.total_amount, { allowZero: false, allowNegative: false }),
      currency,
      tax_amount: normalizeNumber(obj.tax_amount, { allowZero: true, allowNegative: false }),
      suggested_gl_account: suggestedGl,
      suggested_cost_center: suggestedCc,
      suggested_internal_order: suggestedIo,
      line_items: lineItems,
      confidence,
      notes: cleanStr(obj.notes)
    };
  }

  /**
   * Wählt bei großen PDFs die relevantesten Seiten (erste Seiten + letzte Seiten mit Gesamtsumme).
   */
  function selectPdfPagesForVision(totalPages, maxPages = 8) {
    const total = Math.max(0, Math.trunc(Number(totalPages) || 0));
    const limit = Math.max(2, Math.trunc(Number(maxPages) || 8));
    if (total <= limit) {
      return {
        pages: Array.from({ length: total }, (_, i) => i + 1),
        truncated: false,
        totalPages: total
      };
    }
    const tailCount = 2;
    const headCount = limit - tailCount;
    const pages = [];
    for (let i = 1; i <= headCount; i++) pages.push(i);
    for (let i = total - tailCount + 1; i <= total; i++) pages.push(i);
    return {
      pages,
      truncated: true,
      totalPages: total
    };
  }

  /**
   * Erstellt den multimodalen Gemini-Vision-Prompt inklusive zulässiger Sachkonten & Kostenstellen.
   */
  function buildInvoiceExtractionPrompt({ accounts = [], costObjects = [], pageInfo = null } = {}) {
    const sumIds = getSummaryAccountIds(accounts);
    const glList = (accounts || [])
      .filter((a) => a && a.is_active !== false && /^[14]\d{3}$/.test(String(a.id)) && String(a.id) !== '4990' && !isSummaryAccount(a.id, accounts, sumIds))
      .map((a) => `${a.id} (${a.name})`)
      .slice(0, 60);
    const ccList = (costObjects || [])
      .filter((c) => c && c.type === 'COST_CENTER' && c.status !== 'CLOSED')
      .map((c) => `${c.code} (${c.name})`);
    const ioList = (costObjects || [])
      .filter((c) => c && c.type === 'INTERNAL_ORDER' && c.status !== 'CLOSED')
      .map((c) => `${c.code} (${c.name})`);

    const lines = [
      'Analysiere die angehängte Eingangsrechnung (Foto oder mehrseitiges PDF) und extrahiere alle Rechnungsdaten als valides JSON gemäß Schema.',
      'Regeln:',
      '- Beträge als positive Zahlen mit Punkt als Dezimaltrennzeichen (z. B. 1234.56). Bei mehrseitigen Rechnungen den finalen Gesamtbetrag (Brutto) verwenden.',
      '- Datumsangaben strikt im Format YYYY-MM-DD (oder null).',
      '- vendor_iban ohne Leerzeichen (Großbuchstaben), falls erkennbar.',
      '- suggested_gl_account MUSS ein bebuchbares Einzelkonto (1xxx/4xxx) sein, NIEMALS ein Sammelkonto (wie 1000, 1100, 1300, 1400, 4300, 4400, 4500, 4600, 4700).',
      '- Prüfe bei mehreren Seiten in notes kurz die Summenkonsistenz (z. B. ob Positionssumme zum Gesamtbetrag passt).'
    ];
    if (pageInfo && pageInfo.truncated) {
      lines.push(`- Hinweis: Das Dokument hat ${pageInfo.totalPages} Seiten; übergeben wurden die priorisierten Seiten ${pageInfo.pages.join(', ')}.`);
    }
    if (glList.length) lines.push(`Zulässige Sachkonten: ${glList.join(', ')}`);
    if (ccList.length) lines.push(`Verfügbare Kostenstellen: ${ccList.join(', ')}`);
    if (ioList.length) lines.push(`Aktive Innenaufträge: ${ioList.join(', ')}`);
    return lines.join('\n');
  }

  /**
   * Baut den Request-Body für Gemini `generateContent` mit `responseSchema` und `inlineData`.
   */
  function buildGeminiInvoiceRequest({ images = [], accounts = [], costObjects = [], pageInfo = null } = {}) {
    const prompt = buildInvoiceExtractionPrompt({ accounts, costObjects, pageInfo });
    const parts = [{ text: prompt }];
    for (const img of images) {
      if (!img || !img.base64Data) continue;
      parts.push({
        inlineData: {
          mimeType: img.mimeType || 'image/jpeg',
          data: img.base64Data
        }
      });
    }
    return {
      contents: [{ parts }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: INVOICE_GEMINI_SCHEMA
      }
    };
  }

  // ---------- Score-basiertes CSV-Matching gegen offene Rechnungen ----------

  const OP_DATE_WINDOW_DAYS = 7;

  function dateDiffDays(fromIso, toIso) {
    const t1 = Date.parse(String(fromIso || '') + 'T00:00:00Z');
    const t2 = Date.parse(String(toIso || '') + 'T00:00:00Z');
    if (!Number.isFinite(t1) || !Number.isFinite(t2)) return null;
    return Math.round((t2 - t1) / 86400000);
  }

  /**
   * Zentrale String-Normalisierung für Geschäftspartnernamen (OP-Matching):
   * - toLowerCase() + trim()
   * - deutsche Sonderzeichen: ß -> ss, ä -> ae, ö -> oe, ü -> ue
   * - übrige Diakritika entfernen, Satz-/Sonderzeichen entfernen (nur a-z, 0-9, Leerzeichen)
   * - Mehrfach-Leerzeichen auf ein Leerzeichen reduzieren
   */
  function normalizePartnerName(str) {
    return String(str || '')
      .toLowerCase()
      .trim()
      .replace(/ß/g, 'ss')
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Prüft, ob zwei Geschäftspartnernamen nach Normalisierung übereinstimmen.
   * Berücksichtigt abgeschnittene Bank-/VISA-Namen über:
   * - normA.includes(normB) || normB.includes(normA) (kürzerer String >= minSubstringLen, Default 8)
   * - identische erste prefixLen Zeichen (Default 12)
   */
  function partnerNamesMatch(nameA, nameB, { minSubstringLen = 8, prefixLen = 12 } = {}) {
    const normA = normalizePartnerName(nameA);
    const normB = normalizePartnerName(nameB);
    if (!normA || !normB) return false;
    if (normA === normB) return true;
    const shorter = normA.length <= normB.length ? normA : normB;
    const longer = normA.length <= normB.length ? normB : normA;
    if (shorter.length >= minSubstringLen && longer.includes(shorter)) return true;
    if (normA.length >= prefixLen && normB.length >= prefixLen && normA.slice(0, prefixLen) === normB.slice(0, prefixLen)) {
      return true;
    }
    return false;
  }

  function normText(s) {
    return normalizePartnerName(s);
  }

  function normToken(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/ß/g, 'ss')
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/[\s\-_./]/g, '');
  }

  function hasVendorNameMatch(vendorName, counterparty, purpose) {
    if (partnerNamesMatch(vendorName, counterparty)) return true;
    const vNorm = normalizePartnerName(vendorName);
    if (!vNorm || vNorm.length < 3) return false;
    const hay = `${normalizePartnerName(counterparty)} ${normalizePartnerName(purpose)}`.trim();
    if (!hay) return false;
    if (hay.includes(vNorm)) return true;
    const legalStopwords = new Set(['gmbh', 'ag', 'kg', 'ohg', 'ug', 'inc', 'ltd', 'llc', 'co', 'e', 'v', 'mbh', 'se', 'sarl', 'bv', 'und', 'der', 'die', 'das']);
    const tokens = vNorm.split(' ').filter((t) => t.length >= 3 && !legalStopwords.has(t));
    if (!tokens.length) return false;
    const hits = tokens.filter((t) => hay.includes(t));
    return hits.length >= 1 && (tokens.length === 1 || hits.length >= Math.min(2, tokens.length) || tokens[0].length >= 5 && hits.includes(tokens[0]));
  }

  /**
   * Bewertet eine CSV-Umsatzzeile gegen eine offene Rechnung (0..100 Punkte).
   */
  function scoreInvoiceMatch(csvRow, invoice, { dateWindowDays = OP_DATE_WINDOW_DAYS } = {}) {
    const openAmount = r2(Number(invoice?.open_amount ?? invoice?.total_amount ?? 0));
    const csvAmount = Number(csvRow?.amount ?? 0);
    const absAmt = r2(Math.abs(csvAmount));
    const reasons = [];

    // 1. Betrag (max. 45 Punkte)
    let amountScore = 0;
    let amountExact = false;
    let isPartial = false;
    let remainingAfter = null;
    if (openAmount > 0 && csvAmount < 0) {
      const diff = Math.abs(absAmt - openAmount);
      if (diff <= 0.01) {
        amountScore = 45;
        amountExact = true;
        reasons.push(`Betrag exakt (${absAmt.toFixed(2)} €)`);
      } else if (absAmt > 0 && absAmt < openAmount - 0.01) {
        amountScore = 30;
        isPartial = true;
        remainingAfter = r2(openAmount - absAmt);
        reasons.push(`Teilzahlung (${absAmt.toFixed(2)} € von ${openAmount.toFixed(2)} €, Rest ${remainingAfter.toFixed(2)} €)`);
      } else if (diff <= 2.0 || (openAmount > 0 && diff / openAmount <= 0.02)) {
        amountScore = 10;
        reasons.push(`Leichte Betragsabweichung (${diff.toFixed(2)} €)`);
      }
    }

    // 2. IBAN / Referenz / Partnername (max. 35 Punkte)
    let ibanScore = 0;
    let refScore = 0;
    const partnerMatched = partnerNamesMatch(invoice?.vendor_name, csvRow?.counterparty);
    const invIban = normalizeIban(invoice?.vendor_iban);
    const rowIbans = new Set([
      ...(csvRow?.counterpartyIban ? [normalizeIban(csvRow.counterpartyIban)] : []),
      ...extractIbansFromText(csvRow?.rawPurpose || ''),
      ...extractIbansFromText(csvRow?.purpose || '')
    ].filter(Boolean));

    if (invIban && rowIbans.has(invIban)) {
      ibanScore = 20;
      reasons.push('IBAN stimmt überein');
    }

    const hayCompact = normToken(`${csvRow?.purpose || ''} ${csvRow?.rawPurpose || ''} ${csvRow?.counterparty || ''}`);
    const invNum = normToken(invoice?.invoice_number);
    const payRef = normToken(invoice?.payment_reference);
    const refMatched =
      (invNum.length >= 3 && hayCompact.includes(invNum)) ||
      (payRef.length >= 3 && hayCompact.includes(payRef));

    if (refMatched) {
      refScore = 15;
      reasons.push('Rechnungs-/Zahlungsreferenz erkannt');
    } else if (ibanScore === 0 && partnerMatched) {
      refScore = 15;
      reasons.push('Partnername stimmt überein (normalisiert/Prefix)');
    } else if (ibanScore === 0 && hasVendorNameMatch(invoice?.vendor_name, csvRow?.counterparty, csvRow?.purpose)) {
      refScore = 5;
      reasons.push('Lieferantenname erkannt');
    }

    // 3. Datum (max. 20 Punkte)
    let dateScore = 0;
    let inDateWindow = false;
    const postingDate = csvRow?.postingDate || csvRow?.docDate || null;
    if (postingDate) {
      if (invoice?.due_date) {
        const d = dateDiffDays(invoice.due_date, postingDate);
        if (d !== null) {
          if (Math.abs(d) <= dateWindowDays || (d >= -dateWindowDays && d <= 30)) {
            dateScore = 20;
            inDateWindow = Math.abs(d) <= dateWindowDays;
            reasons.push(inDateWindow ? `Datum im OP-Fenster (±${dateWindowDays} T.)` : 'Datum im Fälligkeitsfenster');
          } else if (d >= -14 && d <= 60) {
            dateScore = 12;
            reasons.push('Datum nah an Fälligkeit');
          } else if (Math.abs(d) <= 120) {
            dateScore = 4;
          }
        }
      } else if (invoice?.invoice_date) {
        const d = dateDiffDays(invoice.invoice_date, postingDate);
        if (d !== null) {
          if (Math.abs(d) <= dateWindowDays) {
            dateScore = 20;
            inDateWindow = true;
            reasons.push(`Datum im OP-Fenster (±${dateWindowDays} T.)`);
          } else if (d >= 0 && d <= 30) {
            dateScore = 20;
            reasons.push('Datum innerhalb 30 T. nach Rechnungsdatum');
          } else if (d >= 0 && d <= 60) {
            dateScore = 12;
            reasons.push('Datum innerhalb 60 T. nach Rechnungsdatum');
          } else if (Math.abs(d) <= 120) {
            dateScore = 4;
          }
        }
      }
    }

    const total = amountScore + ibanScore + refScore + dateScore;
    return {
      invoice,
      score: total,
      breakdown: {
        amount: amountScore,
        iban: ibanScore,
        reference: refScore,
        date: dateScore
      },
      amountExact,
      partnerMatched,
      inDateWindow,
      isPartial,
      remainingAfter,
      reasons
    };
  }

  /**
   * Bewertet eine CSV-Zeile gegen alle offenen Rechnungen und klassifiziert nach Schwellenwerten:
   * - strong: Score >= 75 und Vorsprung >= 15 Punkte vor Zweitplatziertem (vorausgewählt)
   * - possible: 50 <= Score < 75 oder Abstand < 15 Punkte (mehrdeutig, nicht vorausgewählt)
   * - none: Score < 50
   */
  function matchCsvRowToInvoices(csvRow, openInvoices = []) {
    const candidates = (openInvoices || [])
      .filter((inv) => inv && ['open', 'partially_cleared'].includes(inv.clearing_status) && Number(inv.open_amount) > 0.005)
      .map((inv) => scoreInvoiceMatch(csvRow, inv))
      .filter((c) => c.score > 0 && c.breakdown.amount > 0)
      .sort((a, b) => b.score - a.score);

    const best = candidates[0] || null;
    const second = candidates[1] || null;
    if (!best || best.score < 50) {
      return {
        tier: 'none',
        preselect: false,
        ambiguous: false,
        best,
        second,
        candidates
      };
    }

    const lead = second ? best.score - second.score : Infinity;
    if (best.score >= 75 && lead >= 15) {
      return {
        tier: 'strong',
        preselect: true,
        ambiguous: false,
        best,
        second,
        candidates
      };
    }

    return {
      tier: 'possible',
      preselect: false,
      ambiguous: best.score >= 75 && lead < 15,
      best,
      second,
      candidates
    };
  }

  /**
   * Ordnet alle CSV-Vorschauzeilen gegen offene Rechnungen zu (ohne automatische Buchung).
   */
  function matchCsvRowsToInvoices(csvRows = [], openInvoices = []) {
    return (csvRows || []).map((row, idx) => ({
      rowIndex: idx,
      row,
      ...matchCsvRowToInvoices(row, openInvoices)
    }));
  }

  /**
   * Findet wahrscheinliche Duplikat-Gruppen unter aktiven Eingangsrechnungen
   * (z. B. doppelter Bonfoto-Upload wie "Müller #7406", 2026-12-23, 1,99 €).
   * Kriterien: identischer Betrag (±0,01 €) UND (gleicher Datei-Hash ODER
   * gleiche Rechnungsnummer beim selben Lieferanten ODER gleicher Lieferant + Datum).
   * Stornierte Belege werden ignoriert.
   */
  function findDuplicateInvoiceGroups(invoices = []) {
    const active = (invoices || []).filter((i) => i && i.clearing_status !== 'reversed');
    const n = active.length;
    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (x) => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    const union = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    const isDupPair = (a, b) => {
      const amtDiff = Math.abs(Number(a.total_amount || 0) - Number(b.total_amount || 0));
      const hashA = String(a.dms_ref?.fileHash || a.file_hash || '').trim().toLowerCase();
      const hashB = String(b.dms_ref?.fileHash || b.file_hash || '').trim().toLowerCase();
      if (hashA && hashB && hashA === hashB) return true;
      if (amtDiff > 0.01) return false;
      const numA = normToken(a.invoice_number);
      const numB = normToken(b.invoice_number);
      const venA = normText(a.vendor_name);
      const venB = normText(b.vendor_name);
      if (numA && numB && numA === numB && (!venA || !venB || venA === venB)) return true;
      if (venA && venB && venA === venB && a.invoice_date && b.invoice_date && a.invoice_date === b.invoice_date) return true;
      return false;
    };

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (isDupPair(active[i], active[j])) union(i, j);
      }
    }

    const buckets = new Map();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      if (!buckets.has(r)) buckets.set(r, []);
      buckets.get(r).push(active[i]);
    }

    const groups = [];
    for (const items of buckets.values()) {
      if (items.length < 2) continue;
      // Bevorzuge als Keeper: 1) ausgeglichen/teilbezahlt, 2) mit DMS-Referenz, 3) älterer Eintrag
      const sorted = [...items].sort((a, b) => {
        const aCleared = a.clearing_status !== 'open' ? 1 : 0;
        const bCleared = b.clearing_status !== 'open' ? 1 : 0;
        if (aCleared !== bCleared) return bCleared - aCleared;
        const aDms = a.dms_ref && (a.dms_ref.path || a.dms_ref.url) ? 1 : 0;
        const bDms = b.dms_ref && (b.dms_ref.path || b.dms_ref.url) ? 1 : 0;
        if (aDms !== bDms) return bDms - aDms;
        return String(a.created_at || '').localeCompare(String(b.created_at || ''));
      });
      const keeper = sorted[0];
      const duplicates = sorted.slice(1);
      const dmsSource = sorted.find((x) => x.dms_ref && (x.dms_ref.path || x.dms_ref.url)) || null;
      groups.push({ keeper, duplicates, items: sorted, dmsSource });
    }
    return groups;
  }

  /**
   * Ermittelt die nächste freie, rein numerische Innenauftrags-ID ab 10001.
   */
  function nextInternalOrderNumber(costObjects = []) {
    let maxNum = 10000;
    for (const c of costObjects || []) {
      if (!c) continue;
      const raw = String(c.code || '').trim();
      if (/^\d{5,}$/.test(raw)) {
        const n = Number(raw);
        if (Number.isInteger(n) && n > maxNum) maxNum = n;
      }
    }
    return String(maxNum + 1);
  }

  /**
   * Validiert einen neuen Innenauftrag (rein numerisch >= 10001, keine Kollision,
   * Bezeichnung Pflicht, exakt eine aktive Kostenstelle Pflicht).
   */
  function validateNewInternalOrder({ code, name, parentCostCenterId, costObjects = [] } = {}) {
    const cleanCode = String(code || '').trim();
    const cleanName = String(name || '').trim();
    const cleanParent = String(parentCostCenterId || '').trim();

    if (!/^\d{5,}$/.test(cleanCode) || Number(cleanCode) < 10001) {
      return { ok: false, error: 'Die Innenauftrags-ID muss rein numerisch und mindestens 10001 sein.' };
    }
    const collision = (costObjects || []).some((c) =>
      c && String(c.code || '').trim().toLowerCase() === cleanCode.toLowerCase()
    );
    if (collision) {
      return { ok: false, error: `Die Innenauftrags-ID ${cleanCode} existiert bereits.` };
    }
    if (!cleanName) {
      return { ok: false, error: 'Bitte eine Bezeichnung für den Innenauftrag eingeben.' };
    }
    if (!cleanParent) {
      return { ok: false, error: 'Bitte genau eine Kostenstelle für den Innenauftrag auswählen.' };
    }
    const parentCc = (costObjects || []).find((c) =>
      c && c.id === cleanParent && c.type === 'COST_CENTER' && c.status !== 'CLOSED'
    );
    if (!parentCc) {
      return { ok: false, error: 'Die gewählte Kostenstelle ist ungültig oder bereits abgeschlossen.' };
    }
    return { ok: true, code: cleanCode, name: cleanName, parentCostCenter: parentCc };
  }


  /**
   * Berechnet Summen- und Differenzstatus für die Live-Anzeige von Kontierungssplits.
   */
  function calcInvoiceSplitStatus(totalAmount, splits = []) {
    const total = Number.isFinite(Number(totalAmount)) && Number(totalAmount) > 0 ? r2(Number(totalAmount)) : 0;
    const list = Array.isArray(splits) ? splits : [];
    let sumCents = 0;
    for (const line of list) {
      const raw = line?.amount;
      if (raw === null || raw === undefined || raw === '') continue;
      const n = Number(String(raw).replace(',', '.'));
      if (Number.isFinite(n) && n > 0) sumCents += Math.round(n * 100);
    }
    const sum = r2(sumCents / 100);
    const totalCents = Math.round(total * 100);
    const diff = r2((totalCents - sumCents) / 100);
    const balanced = total > 0 && Math.abs(totalCents - sumCents) === 0;
    return { total, sum, diff, balanced };
  }

  /**
   * Validiert alle Kontierungspositionen (Soll-Splits) einer Eingangsrechnung.
   * Jede Zeile benötigt ein gültiges, bebuchbares Sachkonto und einen Betrag > 0.
   * Die Summe muss exakt (auf 2 Nachkommastellen) dem Gesamtbetrag entsprechen.
   */
  function validateInvoiceSplits({ totalAmount, splits = [], accounts = [] } = {}) {
    const status = calcInvoiceSplitStatus(totalAmount, splits);
    const errors = [];
    const list = Array.isArray(splits) ? splits : [];
    const normalizedSplits = [];

    if (!(status.total > 0)) {
      errors.push('Bitte einen gültigen Gesamtbetrag > 0 angeben.');
    }
    if (list.length === 0) {
      errors.push('Mindestens eine Kontierungsposition ist erforderlich.');
    }

    list.forEach((line, idx) => {
      const nr = idx + 1;
      const glAccountId = String(line?.glAccountId ?? line?.account_id ?? '').trim();
      const rawAmt = line?.amount;
      const amtNum = (rawAmt === null || rawAmt === undefined || rawAmt === '')
        ? NaN
        : Number(String(rawAmt).replace(',', '.'));
      const amt = Number.isFinite(amtNum) ? r2(amtNum) : NaN;

      if (!glAccountId) {
        errors.push(`Zeile ${nr}: Bitte ein bebuchbares Sachkonto wählen.`);
      } else if (!isBookableInvoiceGlAccount(glAccountId, accounts)) {
        errors.push(`Zeile ${nr}: Konto ${glAccountId} ist nicht direkt bebuchbar (z. B. Sammelkonto oder 4990).`);
      }
      if (!Number.isFinite(amt) || !(amt > 0)) {
        errors.push(`Zeile ${nr}: Betrag muss größer als 0 sein.`);
      }

      normalizedSplits.push({
        glAccountId,
        amount: Number.isFinite(amt) && amt > 0 ? amt : 0,
        costCenterCode: String(line?.costCenterCode ?? '').trim(),
        internalOrderCode: String(line?.internalOrderCode ?? '').trim(),
        costObjectId: line?.costObjectId || null,
        accrualMonths: Math.max(1, Math.trunc(Number(line?.accrualMonths || 1))),
        description: String(line?.description ?? line?.note ?? '').trim()
      });
    });

    if (status.total > 0 && list.length > 0 && !status.balanced) {
      const fmt = (v) => v.toFixed(2).replace('.', ',') + ' €';
      errors.push(
        status.diff > 0
          ? `Summe der Positionen (${fmt(status.sum)}) liegt ${fmt(status.diff)} unter dem Rechnungsbetrag (${fmt(status.total)}).`
          : `Summe der Positionen (${fmt(status.sum)}) überschreitet den Rechnungsbetrag (${fmt(status.total)}) um ${fmt(Math.abs(status.diff))}.`
      );
    }

    return {
      ok: errors.length === 0,
      ...status,
      errors,
      normalizedSplits
    };
  }
  const api = {
    INVOICE_GEMINI_SCHEMA,
    FALLBACK_SUMMARY_ACCOUNTS,
    OP_DATE_WINDOW_DAYS,
    normalizePartnerName,
    partnerNamesMatch,
    getSummaryAccountIds,
    isSummaryAccount,
    isBookableInvoiceGlAccount,
    resolvePayableAccountId,
    normalizeNumber,
    normalizeDate,
    normalizeIban,
    extractIbansFromText,
    parseAndValidateInvoiceJson,
    selectPdfPagesForVision,
    buildInvoiceExtractionPrompt,
    buildGeminiInvoiceRequest,
    scoreInvoiceMatch,
    matchCsvRowToInvoices,
    matchCsvRowsToInvoices,
    findDuplicateInvoiceGroups,
    nextInternalOrderNumber,
    validateNewInternalOrder,
    calcInvoiceSplitStatus,
    validateInvoiceSplits
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.FinInvoices = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
