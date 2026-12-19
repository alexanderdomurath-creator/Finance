// payslip.js – DOM-freier SAP-Gehaltsabrechnungs-Parser, Konsistenzcheck & Bank-Abgleich.
// Im Browser global `window.FinPayslip`, in Node per `require('./payslip.js')`.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FinPayslip = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

  const MONTHS_DE = {
    januar: '01', jan: '01',
    februar: '02', feb: '02',
    märz: '03', maerz: '03', mär: '03', mrz: '03',
    april: '04', apr: '04',
    mai: '05',
    juni: '06', jun: '06',
    juli: '07', jul: '07',
    august: '08', aug: '08',
    september: '09', sep: '09', sept: '09',
    oktober: '10', okt: '10',
    november: '11', nov: '11',
    dezember: '12', dez: '12'
  };

  /**
   * Parst deutsche/englische Beträge inkl. nachgestelltem Minus (typisch für SAP: "1.234,56-").
   */
  function parseSapAmount(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? r2(raw) : NaN;
    let s = String(raw || '').trim();
    if (!s) return NaN;
    let neg = false;
    if (s.endsWith('-')) { neg = true; s = s.slice(0, -1).trim(); }
    else if (s.startsWith('-')) { neg = true; s = s.slice(1).trim(); }
    else if (s.startsWith('+')) { s = s.slice(1).trim(); }
    s = s.replace(/[€\s]/g, '');
    if (s.includes(',') && s.includes('.')) {
      if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
      else s = s.replace(/,/g, '');
    } else if (s.includes(',')) {
      s = s.replace(',', '.');
    }
    const n = parseFloat(s);
    if (!Number.isFinite(n)) return NaN;
    return r2(neg ? -Math.abs(n) : n);
  }

  /**
   * Extrahiert alle Beträge am/im Zeilenende (z. B. "1.234,56" oder "450,00-").
   */
  function extractAmountsFromLine(line) {
    const matches = String(line || '').match(/-?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}(?:\s*-)?/g) || [];
    return matches.map(parseSapAmount).filter(Number.isFinite);
  }

  /**
   * Maskiert sensible persönliche Kennungen (IBAN, SV-Nr., Steuer-ID), bevor Text gespeichert oder an KI gesendet wird.
   */
  function sanitizePayslipText(text) {
    return String(text || '')
      .replace(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3}(?![.,]\d))?\b/g, '[IBAN]')
      .replace(/\b\d{2}\s?\d{6}\s?[A-Z]\s?\d{3}\b/g, '[SV-NR]')
      .replace(/\b\d{2}\s?\d{3}\s?\d{3}\s?\d{3}\b/g, '[STEUER-ID]');
  }

  /**
   * Extrahiert Text aus einem PDF-ArrayBuffer mittels pdf.js (sortiert nach Y-Zeile und X-Position).
   */
  async function extractPdfText(arrayBuffer, pdfjsLib) {
    if (!pdfjsLib || typeof pdfjsLib.getDocument !== 'function') {
      throw new Error('pdf.js ist nicht geladen.');
    }
    const doc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const pages = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const rows = [];
      for (const item of content.items || []) {
        const str = String(item.str || '').trim();
        if (!str) continue;
        const x = item.transform ? item.transform[4] : 0;
        const y = item.transform ? item.transform[5] : 0;
        let row = rows.find((r) => Math.abs(r.y - y) <= 2.0);
        if (!row) {
          row = { y, items: [] };
          rows.push(row);
        }
        row.items.push({ x, str });
      }
      rows.sort((a, b) => b.y - a.y);
      const lines = rows.map((r) =>
        r.items.sort((a, b) => a.x - b.x).map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim()
      ).filter(Boolean);
      pages.push(lines.join('\n'));
    }
    return pages.join('\n');
  }

  function detectPeriod(lines) {
    const full = lines.join('\n');
    // 1) "01.11.2026 - 30.11.2026" oder "01.11.2026 bis 30.11.2026"
    let m = full.match(/\b\d{2}\.(\d{2})\.(\d{4})\s*(?:-|–|bis)\s*\d{2}\.\1\.\2\b/i);
    if (m) return `${m[2]}-${m[1]}`;

    // 2) "Abrechnungszeitraum 11/2026" oder "für Monat 11.2026" oder "2026-11"
    m = full.match(/(?:Abrechnungszeitraum|Abrechnungsmonat|Für Monat|Monat|Periode)\s*[:.]?\s*(?:(\d{2})[./](\d{4})|(\d{4})-(\d{2}))/i);
    if (m) return m[1] ? `${m[2]}-${m[1]}` : `${m[3]}-${m[4]}`;

    // 3) Deutscher Monatsname + Jahr: "November 2026"
    const monthRegex = new RegExp(`\\b(${Object.keys(MONTHS_DE).join('|')})\\s+(20\\d{2})\\b`, 'i');
    m = full.match(monthRegex);
    if (m) return `${m[2]}-${MONTHS_DE[m[1].toLowerCase()]}`;

    // 4) Fallback: einzelnes MM/YYYY oder MM.YYYY im Kopf
    for (const line of lines.slice(0, 25)) {
      const hm = line.match(/\b(0[1-9]|1[0-2])[./](20\d{2})\b/);
      if (hm) return `${hm[2]}-${hm[1]}`;
    }
    return '';
  }

  function detectPayDate(lines) {
    for (const line of lines) {
      if (/(?:Zahltag|Auszahlungsdatum|Überweisungsdatum|Wertstellung|Auszahlung am)/i.test(line)) {
        const m = line.match(/\b(\d{2})\.(\d{2})\.(20\d{2})\b/);
        if (m) return `${m[3]}-${m[2]}-${m[1]}`;
      }
    }
    return null;
  }

  function detectTaxClass(lines) {
    const ROMAN = { I: '1', II: '2', III: '3', IV: '4', V: '5', VI: '6' };
    for (const line of lines) {
      const m = line.match(/(?:Steuerklasse|St\.?-?Kl\.?|StKl)\s*[:.]?\s*(VI|IV|III|II|I|V|[1-6])\b/i);
      if (m) {
        const val = m[1].toUpperCase();
        return ROMAN[val] || val;
      }
    }
    return '';
  }

  function detectEmployer(lines) {
    for (const line of lines.slice(0, 15)) {
      const m = line.match(/(?:Firma|Arbeitgeber)\s*[:]\s*(.+)$/i);
      if (m && m[1].trim().length >= 2) return m[1].trim().slice(0, 80);
    }
    for (const line of lines.slice(0, 10)) {
      if (/\b(?:GmbH|AG|SE|KG|OHG|e\.V\.|mbH|UG)\b/.test(line) && line.length <= 80) {
        return line.trim();
      }
    }
    return '';
  }

  /**
   * Parst einen SAP-Entgeltnachweis-Text in ein strukturiertes Gehaltsabrechnungs-Objekt.
   */
  function parseSapPayslip(rawText) {
    const text = sanitizePayslipText(rawText);
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    const result = {
      period: detectPeriod(lines),
      pay_date: detectPayDate(lines),
      employer: detectEmployer(lines),
      tax_class: detectTaxClass(lines),
      gross_base: 0,
      gross_bonus: 0,
      gross_benefit: 0,
      gross_total: 0,
      tax_income: 0,
      tax_soli: 0,
      tax_church: 0,
      sv_kv: 0,
      sv_rv: 0,
      sv_av: 0,
      sv_pv: 0,
      other_deductions: 0,
      other_additions: 0,
      net_statutory: 0,
      net_payout: 0,
      line_items: []
    };

    const pickLastPositive = (amts) => {
      if (!amts.length) return NaN;
      return Math.abs(amts[amts.length - 1]);
    };

    const pickSignedLast = (amts) => {
      if (!amts.length) return NaN;
      return amts[amts.length - 1];
    };

    let inPostNetSection = false;

    for (const line of lines) {
      const amts = extractAmountsFromLine(line);
      if (!amts.length) continue;
      const lower = line.toLowerCase();

      const isPayoutLine = /(?:^|\s)(?:auszahlungsbetrag|überweisungsbetrag|auszahlung|überweisung)\b/i.test(lower);
      // Arbeitgeber-Anteile, Jahres-/Kumulationswerte und reine Bemessungsgrundlagen überspringen
      const isAgPart = /\b(?:ag-?anteil|ag-?zuschuss|arbeitgeberanteil|arbeitgeberzuschuss|ag\s+zur)\b/i.test(lower);
      const isBruttoBasis = /\b(?:steuer-?brutto|lst-?brutto|sv-?brutto|kv-?brutto|rv-?brutto|av-?brutto|pv-?brutto|gesamtbrutto\s+vorj|kumuliert|vorjahr|\bytd\b)\b/i.test(lower);
      const isMetaLine = !isPayoutLine && /\b(?:steuerklasse|steuer-?id|iban|bic|personalnummer|pers\.?-?nr|kostenstelle|urlaub|eintritt|austritt|geburtsdatum|krankenkasse|bankverbindung|seite\s+\d)\b/i.test(lower);
      if (isAgPart || isBruttoBasis || isMetaLine) continue;

      const val = pickLastPositive(amts);
      const signed = pickSignedLast(amts);

      if (/gesamt-?brutto|bruttoentgelt|bruttobezüge|summe\s+brutto/i.test(lower)) {
        if (!result.gross_total) result.gross_total = val;
        result.line_items.push({ label: line, amount: val, category: 'gross_total' });
      } else if (/\b(?:gesetzliches\s+netto|gesetzl\.?\s*netto|nettoentgelt|netto-?verdienst)\b/i.test(lower)) {
        if (!result.net_statutory) result.net_statutory = val;
        inPostNetSection = true;
        result.line_items.push({ label: line, amount: val, category: 'net_statutory' });
      } else if (isPayoutLine) {
        if (!result.net_payout) result.net_payout = val;
        inPostNetSection = false;
        result.line_items.push({ label: line, amount: val, category: 'net_payout' });
      } else if (/lohnsteuer|\blst\.?\b/i.test(lower) && !/brutto|basis|frei/i.test(lower)) {
        result.tax_income = r2(result.tax_income + val);
        result.line_items.push({ label: line, amount: -val, category: 'tax_income' });
      } else if (/solidaritätszuschlag|\bsoli\b|\bsolz\b/i.test(lower)) {
        result.tax_soli = r2(result.tax_soli + val);
        result.line_items.push({ label: line, amount: -val, category: 'tax_soli' });
      } else if (/kirchensteuer|\bki\.?st\b/i.test(lower)) {
        result.tax_church = r2(result.tax_church + val);
        result.line_items.push({ label: line, amount: -val, category: 'tax_church' });
      } else if (/\b(?:kv-?beitrag|krankenversicherung|krankenvers\.|kv[\s-]+an|kv-?an-?anteil)\b/i.test(lower)) {
        result.sv_kv = r2(result.sv_kv + val);
        result.line_items.push({ label: line, amount: -val, category: 'sv_kv' });
      } else if (/\b(?:rv-?beitrag|rentenversicherung|rentenvers\.|rv[\s-]+an|rv-?an-?anteil)\b/i.test(lower)) {
        result.sv_rv = r2(result.sv_rv + val);
        result.line_items.push({ label: line, amount: -val, category: 'sv_rv' });
      } else if (/\b(?:av-?beitrag|arbeitslosenversicherung|arbeitslosenvers\.|av[\s-]+an|av-?an-?anteil)\b/i.test(lower)) {
        result.sv_av = r2(result.sv_av + val);
        result.line_items.push({ label: line, amount: -val, category: 'sv_av' });
      } else if (/\b(?:pv-?beitrag|pflegeversicherung|pflegevers\.|pv[\s-]+an|pv-?an-?anteil)\b/i.test(lower)) {
        result.sv_pv = r2(result.sv_pv + val);
        result.line_items.push({ label: line, amount: -val, category: 'sv_pv' });
      } else if (/\b(?:geldwerter\s+vorteil|sachbezug|firmenwagen|dienstwagen|jobrad|fahrradleasing)\b/i.test(lower)) {
        if (signed >= 0) {
          result.gross_benefit = r2(result.gross_benefit + val);
          result.line_items.push({ label: line, amount: val, category: 'gross_benefit' });
        } else {
          result.other_deductions = r2(result.other_deductions + val);
          result.line_items.push({ label: line, amount: -val, category: 'other_deductions' });
        }
      } else if (/(?:^|\s)(?:bonus|prämie|weihnachtsgeld|urlaubsgeld|einmalzahlung|tantieme|sonderzahlung|13\.\s*gehalt|überstunden|zulage|rufbereitschaft)\b/i.test(lower)) {
        result.gross_bonus = r2(result.gross_bonus + val);
        result.line_items.push({ label: line, amount: val, category: 'gross_bonus' });
      } else if (/\b(?:bav|entgeltumwandlung|vermögenswirksam|vl-?sparen|abzug\s+sachbezug|kantinenabzug|kantine|netto-?abzug|deutschlandticket|jobticket|vorschuss|pfändung)\b/i.test(lower)) {
        result.other_deductions = r2(result.other_deductions + val);
        result.line_items.push({ label: line, amount: -val, category: 'other_deductions' });
      } else if (/\b(?:zuschuss|erstattung|reisekosten|auslagen|spesen|fahrgeld|aufwandsentschädigung)\b/i.test(lower) && signed > 0) {
        result.other_additions = r2(result.other_additions + val);
        result.line_items.push({ label: line, amount: val, category: 'other_additions' });
      } else if (inPostNetSection && !/\b(?:summe\s+netto|netto-?bezüge|netto-?abzüge)\b/i.test(lower)) {
        if (signed < 0) {
          result.other_deductions = r2(result.other_deductions + val);
          result.line_items.push({ label: line, amount: -val, category: 'other_deductions' });
        } else if (signed > 0) {
          result.other_additions = r2(result.other_additions + val);
          result.line_items.push({ label: line, amount: val, category: 'other_additions' });
        }
      } else {
        result.line_items.push({ label: line, amount: signed, category: 'unclassified' });
      }
    }

    if (!result.net_payout && result.net_statutory) result.net_payout = result.net_statutory;
    if (result.gross_total > 0) {
      result.gross_base = r2(Math.max(0, result.gross_total - result.gross_bonus - result.gross_benefit));
    }

    // Falls gesetzliches Netto und Auszahlungsbetrag bekannt sind und die Differenz nicht über Einzelzeilen erfasst wurde:
    if (result.net_statutory > 0 && result.net_payout > 0 && result.other_deductions === 0 && result.other_additions === 0) {
      const netGap = r2(result.net_statutory - result.net_payout);
      if (netGap > 0.01) result.other_deductions = netGap;
      else if (netGap < -0.01) result.other_additions = Math.abs(netGap);
    }

    return result;
  }

  /**
   * Prüft rechnerisch, ob Brutto - Steuern - SV - sonstige Abzüge + Zuschüsse == Auszahlungsbetrag.
   */
  function checkConsistency(p) {
    const gross = Number(p?.gross_total) || 0;
    const totalTaxes = r2((Number(p?.tax_income) || 0) + (Number(p?.tax_soli) || 0) + (Number(p?.tax_church) || 0));
    const totalSv = r2((Number(p?.sv_kv) || 0) + (Number(p?.sv_rv) || 0) + (Number(p?.sv_av) || 0) + (Number(p?.sv_pv) || 0));
    const otherDed = Number(p?.other_deductions) || 0;
    const otherAdd = Number(p?.other_additions) || 0;
    const netStatutory = Number(p?.net_statutory) || 0;
    const payout = Number(p?.net_payout) || 0;

    const expectedNet = r2(gross - totalTaxes - totalSv - otherDed + otherAdd);
    const diff = r2(payout - expectedNet);
    const ok = gross > 0 && payout > 0 && Math.abs(diff) <= 0.05;

    const netToPayoutDiff = r2(payout - netStatutory);
    const netToPayoutExpected = r2(netStatutory - otherDed + otherAdd);
    const netToPayoutGap = netStatutory > 0 && payout > 0 ? r2(payout - netToPayoutExpected) : 0;
    const netToPayoutOk = netStatutory <= 0 || payout <= 0 || Math.abs(netToPayoutGap) <= 0.05;

    const effectiveTaxRate = gross > 0 ? r2((totalTaxes / gross) * 100) : 0;
    const effectiveSvRate = gross > 0 ? r2((totalSv / gross) * 100) : 0;
    const effectiveTotalRate = gross > 0 ? r2(((totalTaxes + totalSv) / gross) * 100) : 0;

    return {
      expectedNet,
      diff,
      ok,
      netStatutory,
      netToPayoutDiff,
      netToPayoutGap,
      netToPayoutOk,
      totalTaxes,
      totalSv,
      effectiveTaxRate,
      effectiveSvRate,
      effectiveTotalRate
    };
  }

  function daysBetween(isoA, isoB) {
    const a = Date.parse(isoA);
    const b = Date.parse(isoB);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return Infinity;
    return Math.abs(a - b) / 86400000;
  }

  /**
   * Sucht den passenden Gehaltseingang in den Bankbelegen (`docs`: [{ id, posting_date, amount, text, account_id, category_account_id }]).
   */
  function matchPayslipToDocuments(payslip, docs) {
    const payout = Number(payslip?.net_payout) || 0;
    if (payout <= 0 || !Array.isArray(docs) || !docs.length) {
      return { matched: null, candidates: [], status: 'unmatched' };
    }

    const refDate = payslip.pay_date || (payslip.period ? `${payslip.period}-28` : null);
    const employerWords = String(payslip.employer || '')
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !/^(gmbh|ag|mbh|deutschland)$/i.test(w));

    const scored = [];
    for (const d of docs) {
      const amt = Number(d.amount) || 0;
      if (amt <= 0) continue;
      const amtDiff = Math.abs(amt - payout);
      const dayDiff = refDate ? daysBetween(d.posting_date, refDate) : 0;
      const sameMonth = payslip.period && String(d.posting_date || '').startsWith(payslip.period);
      if (amtDiff > 0.02 && !sameMonth) continue;
      if (amtDiff > Math.max(50, payout * 0.1)) continue;
      if (refDate && !sameMonth && dayDiff > 12) continue;

      let score = 0;
      if (amtDiff <= 0.01) score += 100;
      else score += Math.max(0, 30 - amtDiff);

      if (sameMonth) score += 20;
      else if (dayDiff <= 5) score += 15;

      const cat = String(d.category_account_id || '');
      if (cat === '3000') score += 30;
      else if (cat === '4990') score += 20;

      const txt = String(d.text || '').toLowerCase();
      if (/gehalt|lohn|entgelt|bezüge|salär|payroll/i.test(txt)) score += 25;
      if (employerWords.some((w) => txt.includes(w))) score += 25;

      scored.push({ doc: d, score, amtDiff: r2(amt - payout), dayDiff });
    }

    scored.sort((a, b) => b.score - a.score);
    const best = scored[0] || null;
    if (!best) return { matched: null, candidates: [], status: 'unmatched' };

    if (Math.abs(best.amtDiff) > 0.01) {
      return { matched: best.doc, amtDiff: best.amtDiff, candidates: scored.slice(0, 3), status: 'amount_mismatch' };
    }
    const cat = String(best.doc.category_account_id || '');
    const status = cat === '3000' ? 'matched_3000' : (cat === '4990' ? 'matched_4990' : 'matched_other');
    return { matched: best.doc, amtDiff: 0, candidates: scored.slice(0, 3), status };
  }

  /**
   * Vergleicht die aktuelle Abrechnung mit dem Vormonat und liefert strukturierte Abweichungen.
   */
  function diffWithPrevious(current, previous) {
    if (!current || !previous) return null;
    const cCons = checkConsistency(current);
    const pCons = checkConsistency(previous);
    const dGross = r2((Number(current.gross_total) || 0) - (Number(previous.gross_total) || 0));
    const dNet = r2((Number(current.net_payout) || 0) - (Number(previous.net_payout) || 0));
    const dTax = r2(cCons.totalTaxes - pCons.totalTaxes);
    const dSv = r2(cCons.totalSv - pCons.totalSv);
    const notes = [];
    if (Math.abs(dGross) >= 0.5) notes.push(`Brutto ${dGross >= 0 ? '+' : ''}${dGross.toFixed(2).replace('.', ',')} €`);
    if (Math.abs(dTax) >= 0.5) notes.push(`Steuern ${dTax >= 0 ? '+' : ''}${dTax.toFixed(2).replace('.', ',')} €`);
    if (Math.abs(dSv) >= 0.5) notes.push(`SV ${dSv >= 0 ? '+' : ''}${dSv.toFixed(2).replace('.', ',')} €`);
    if (Math.abs(dNet) >= 0.5) notes.push(`Netto ${dNet >= 0 ? '+' : ''}${dNet.toFixed(2).replace('.', ',')} €`);
    return {
      previousPeriod: previous.period,
      dGross,
      dNet,
      dTax,
      dSv,
      summary: notes.length ? notes.join(' · ') : 'Identisch zum Vormonat'
    };
  }

  /**
   * Aggregiert Gehaltsabrechnungen für einen Zeitraum (`range = { fromMonth, toMonth }`).
   */
  function summarizePayslips(payslips, range) {
    const list = (Array.isArray(payslips) ? payslips : []).filter((p) => {
      if (!p || !p.period) return false;
      if (range?.fromMonth && p.period < range.fromMonth) return false;
      if (range?.toMonth && p.period > range.toMonth) return false;
      return true;
    });

    const acc = {
      count: list.length,
      grossBase: 0,
      grossBonus: 0,
      grossBenefit: 0,
      grossTotal: 0,
      taxIncome: 0,
      taxSoli: 0,
      taxChurch: 0,
      totalTaxes: 0,
      svKv: 0,
      svRv: 0,
      svAv: 0,
      svPv: 0,
      totalSv: 0,
      otherDeductions: 0,
      otherAdditions: 0,
      netStatutory: 0,
      netPayout: 0,
      netToPayoutDiff: 0,
      effectiveTaxRate: 0,
      effectiveSvRate: 0,
      effectiveTotalRate: 0,
      netRate: 0,
      byMonth: []
    };

    const sorted = [...list].sort((a, b) => String(a.period).localeCompare(String(b.period)));
    for (const p of sorted) {
      const gTotal = Number(p.gross_total) || 0;
      const tInc = Number(p.tax_income) || 0;
      const tSol = Number(p.tax_soli) || 0;
      const tChu = Number(p.tax_church) || 0;
      const sKv = Number(p.sv_kv) || 0;
      const sRv = Number(p.sv_rv) || 0;
      const sAv = Number(p.sv_av) || 0;
      const sPv = Number(p.sv_pv) || 0;
      const tSum = r2(tInc + tSol + tChu);
      const sSum = r2(sKv + sRv + sAv + sPv);
      const net = Number(p.net_payout) || 0;

      acc.grossBase = r2(acc.grossBase + (Number(p.gross_base) || 0));
      acc.grossBonus = r2(acc.grossBonus + (Number(p.gross_bonus) || 0));
      acc.grossBenefit = r2(acc.grossBenefit + (Number(p.gross_benefit) || 0));
      acc.grossTotal = r2(acc.grossTotal + gTotal);
      acc.taxIncome = r2(acc.taxIncome + tInc);
      acc.taxSoli = r2(acc.taxSoli + tSol);
      acc.taxChurch = r2(acc.taxChurch + tChu);
      acc.totalTaxes = r2(acc.totalTaxes + tSum);
      acc.svKv = r2(acc.svKv + sKv);
      acc.svRv = r2(acc.svRv + sRv);
      acc.svAv = r2(acc.svAv + sAv);
      acc.svPv = r2(acc.svPv + sPv);
      acc.totalSv = r2(acc.totalSv + sSum);
      acc.otherDeductions = r2(acc.otherDeductions + (Number(p.other_deductions) || 0));
      acc.otherAdditions = r2(acc.otherAdditions + (Number(p.other_additions) || 0));
      acc.netStatutory = r2(acc.netStatutory + (Number(p.net_statutory) || 0));
      acc.netPayout = r2(acc.netPayout + net);

      acc.byMonth.push({
        period: p.period,
        payslipId: p.id || null,
        matchedDocumentId: p.matched_document_id || null,
        grossTotal: gTotal,
        totalTaxes: tSum,
        totalSv: sSum,
        netStatutory: Number(p.net_statutory) || 0,
        netPayout: net
      });
    }

    acc.netToPayoutDiff = acc.netStatutory > 0 ? r2(acc.netPayout - acc.netStatutory) : 0;

    if (acc.grossTotal > 0) {
      acc.effectiveTaxRate = r2((acc.totalTaxes / acc.grossTotal) * 100);
      acc.effectiveSvRate = r2((acc.totalSv / acc.grossTotal) * 100);
      acc.effectiveTotalRate = r2(((acc.totalTaxes + acc.totalSv) / acc.grossTotal) * 100);
      acc.netRate = r2((acc.netPayout / acc.grossTotal) * 100);
    }

    return acc;
  }

  /**
   * Klassifiziert Belege für das sichere Löschen von Gehalts- & Brutto-Netto-Daten.
   * Normale Bankeingänge (source = 'bank_import') und ember-Belege bleiben IMMER geschützt.
   */
  function classifyPayslipCleanupDocs(docs = [], payslips = []) {
    const psList = Array.isArray(payslips) ? payslips : [];
    const docList = Array.isArray(docs) ? docs : [];
    const linkedIds = new Set(
      psList.filter((p) => p && p.matched_document_id).map((p) => String(p.matched_document_id))
    );
    const lineItemCount = psList.reduce(
      (sum, p) => sum + (Array.isArray(p?.line_items) ? p.line_items.length : 0),
      0
    );

    const manualClearingIds = [];
    let protectedBank3000Count = 0;

    for (const d of docList) {
      if (!d || d.status === 'reversed') continue;
      const items = Array.isArray(d.fin_document_items) ? d.fin_document_items : [];

      if (d.source === 'bank_import' && items.some((it) => String(it?.account_id || '') === '3000')) {
        protectedBank3000Count += 1;
        continue;
      }

      if (d.source !== 'manual' || d.status !== 'open' || d.ember_receipt_id) continue;
      if (items.length !== 2) continue;

      const has1900 = items.some((it) => String(it?.account_id || '') === '1900' && Number(it?.amount) > 0);
      const has3000 = items.some((it) => String(it?.account_id || '') === '3000' && Number(it?.amount) < 0);
      if (!has1900 || !has3000) continue;

      const isLinked = linkedIds.has(String(d.id));
      const isByDesc = items.some((it) => /^Gehaltsabrechnung\s/i.test(String(it?.description || '')));
      if (isLinked || isByDesc) {
        manualClearingIds.push(String(d.id));
      }
    }

    return {
      payslipCount: psList.length,
      lineItemCount,
      manualClearingIds,
      protectedBank3000Count
    };
  }

  /**
   * Entfernt defensive Gehalts-/Payslip-Cache-Keys aus localStorage/sessionStorage.
   * Bewahrt ausdrücklich den Toggle 'stash.hideSalary.v1' und Demo-Container-Keys.
   */
  function purgePayslipBrowserStorage(localStore, sessionStore) {
    const KEEP_KEYS = new Set(['stash.hideSalary.v1', 'stash.demo.state.v1', 'is_demo']);
    const MATCH_RE = /(?:payslip|brutto.?netto|gehaltsabrechnung)/i;
    const removed = [];
    for (const store of [localStore, sessionStore]) {
      if (!store || typeof store.length !== 'number' || typeof store.key !== 'function') continue;
      const toRemove = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k && !KEEP_KEYS.has(k) && MATCH_RE.test(k)) toRemove.push(k);
      }
      for (const k of toRemove) {
        try {
          store.removeItem(k);
          removed.push(k);
        } catch { /* ignore */ }
      }
    }
    return removed;
  }

  return {
    parseSapAmount,
    sanitizePayslipText,
    extractPdfText,
    parseSapPayslip,
    checkConsistency,
    matchPayslipToDocuments,
    diffWithPrevious,
    summarizePayslips,
    classifyPayslipCleanupDocs,
    purgePayslipBrowserStorage
  };
});
