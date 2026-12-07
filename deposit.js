// deposit.js – KI-gestützte Pfandflaschen-Erkennung & Buchungsvorbereitung (Soll 1320 / Haben 2000)
import { getAiConfig } from './aiSuggest.js?v=20261207-221';

export const DEPOSIT_DEBIT_ACCOUNT = '1320';   // Pfandguthaben (Aktiva)
export const DEPOSIT_CONTRA_ACCOUNT = '2000';  // Eigenkapital / Eröffnungsbilanz (Passiva)

export const STANDARD_DEPOSIT_RATES = [
  { rate: 0.25, label: 'Einweg (DPG) – 0,25 €' },
  { rate: 0.15, label: 'Mehrweg PET / Bügel / Saft – 0,15 €' },
  { rate: 0.08, label: 'Mehrweg Bier (0,33/0,5 l) – 0,08 €' },
  { rate: 1.50, label: 'Getränkekasten (leer) – 1,50 €' },
  { rate: 3.30, label: 'Bierkasten (20×0,08 + 1,50/1,70) – 3,30 €' }
];

export const round2 = n => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

export function parseJsonResponse(text) {
  const cleaned = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
  return JSON.parse(cleaned);
}

/**
 * Erstellt den Vision-Prompt für deutsches Pfandgut (Einweg 0,25 €, Mehrweg 0,15 € / 0,08 €).
 */
export function buildDepositPrompt() {
  return [
    'Du bist ein präziser Assistent zur Erkennung und Berechnung von deutschem Flaschen- und Dosenpfand anhand eines Fotos.',
    'Analysiere alle sichtbaren Flaschen, Dosen oder Getränkekästen auf dem Bild und zähle sie sorgfältig.',
    'Verwende die deutschen Pfandsätze:',
    '- 0.25 EUR: Einweg-PET-Flaschen und Getränkedosen (DPG-Pfand, z. B. Cola/Wasser/Energy-Dosen und dünne Einweg-PET-Flaschen)',
    '- 0.15 EUR: Mehrweg-PET-Flaschen (dickwandig), Bügelflaschen (z. B. Flensburger, Hacker-Pschorr), Club-Mate-/Saft-/Milch-Mehrweg-Glasflaschen',
    '- 0.08 EUR: Standard-Mehrweg-Bierflaschen aus Glas ohne Bügelverschluss (0,33 l / 0,5 l, Kronkorken)',
    '- 1.50 EUR: Leerer Getränkekasten (ohne Flaschen; falls volle Kästen sichtbar sind, Flaschen und Kasten getrennt oder mit passendem Pfandsatz aufführen)',
    '- 0.00 EUR: Pfandfreie Behälter (z. B. Wein, Spirituosen, Tetrapak) nicht mit Pfand berechnen (oder ganz weglassen).',
    '',
    'Antworte ausschließlich als JSON-Objekt mit genau dieser Struktur:',
    '{',
    '  "items": [',
    '    { "label": "<kurze Bezeichnung auf Deutsch, z. B. PET-Einwegflaschen>", "count": 4, "unit_deposit": 0.25 }',
    '  ],',
    '  "notes": "<optionaler kurzer Hinweis bei verdeckten oder unsicheren Flaschen, sonst leer>"',
    '}',
    '',
    'Regeln:',
    '- count muss eine ganze Zahl >= 1 sein.',
    '- unit_deposit muss eine Zahl in EUR >= 0 sein (z. B. 0.25, 0.15, 0.08, 1.50).',
    '- Wenn keine Pfandbehälter erkennbar sind, gib {"items": [], "notes": "Keine Pfandflaschen erkannt"} zurück.'
  ].join('\n');
}

/**
 * Validiert und normalisiert die KI-Antwort; Summen werden immer deterministisch in JS berechnet.
 */
export function normalizeDepositResult(parsed) {
  const rawItems = Array.isArray(parsed?.items) ? parsed.items : [];
  const items = [];
  for (const row of rawItems) {
    if (!row || typeof row !== 'object') continue;
    const count = Math.round(Number(row.count));
    const unitDeposit = round2(Number(String(row.unit_deposit ?? '').replace(',', '.')));
    if (!Number.isFinite(count) || count <= 0) continue;
    if (!Number.isFinite(unitDeposit) || unitDeposit <= 0) continue;
    const label = String(row.label || 'Pfandgut').trim().slice(0, 80) || 'Pfandgut';
    const lineTotal = round2(count * unitDeposit);
    items.push({ label, count, unit_deposit: unitDeposit, line_total: lineTotal });
  }
  const totalAmount = round2(items.reduce((s, it) => s + it.line_total, 0));
  const totalCount = items.reduce((s, it) => s + it.count, 0);
  const notes = String(parsed?.notes || '').trim().slice(0, 200);
  return { items, totalAmount, totalCount, notes };
}

/**
 * Formatiert eine knappe deutsche Beschreibung für die Buchungszeile (z. B. "4× 0,25 € · 2× 0,08 €").
 */
export function formatDepositDescription(items, notes = '') {
  const parts = (items || [])
    .filter(it => it.count > 0 && it.unit_deposit > 0)
    .map(it => `${it.count}× ${it.label} (${it.unit_deposit.toFixed(2).replace('.', ',')} €)`);
  const base = parts.length ? `Pfand: ${parts.join(', ')}` : 'Pfandguthaben';
  const extra = notes ? ` – ${notes}` : '';
  return (base + extra).slice(0, 220);
}

/**
 * Baut den ausgeglichenen Hauptbuch-Beleg für `fin_post_document`:
 *   Soll:  1320 Pfandguthaben (+Betrag)
 *   Haben: 2000 Eigenkapital / Eröffnungsbilanz (-Betrag)
 */
export function buildDepositDocumentPayload({
  items = [],
  totalAmount = 0,
  postingDate = '',
  notes = '',
  debitAccountId = DEPOSIT_DEBIT_ACCOUNT,
  contraAccountId = DEPOSIT_CONTRA_ACCOUNT,
  rawHash = null
} = {}) {
  const computed = items.length
    ? round2(items.reduce((s, it) => s + round2((Number(it.count) || 0) * (Number(it.unit_deposit) || 0)), 0))
    : round2(totalAmount);
  if (!Number.isFinite(computed) || computed <= 0) {
    throw new Error('Pfandbetrag muss größer als 0,00 € sein.');
  }
  const date = String(postingDate || '').trim() || new Date().toISOString().slice(0, 10);
  const desc = formatDepositDescription(items, notes);
  return {
    p_doc_date: date,
    p_posting_date: date,
    p_merchant_id: null,
    p_total_amount: computed,
    p_status: 'cleared',
    p_source: 'manual',
    p_raw_hash: rawHash || null,
    p_ember_receipt_id: null,
    p_items: [
      {
        account_id: String(debitAccountId || DEPOSIT_DEBIT_ACCOUNT),
        amount: computed,
        description: desc
      },
      {
        account_id: String(contraAccountId || DEPOSIT_CONTRA_ACCOUNT),
        amount: -computed,
        description: 'Eröffnungsbuchung Pfandguthaben'
      }
    ]
  };
}

/**
 * Skaliert ein Bild-File im Browser auf max. `maxEdge` px (JPEG), damit Handyfotos schnell an die Vision-API gehen.
 */
export async function resizeImageFile(file, maxEdge = 1600, quality = 0.82) {
  if (!file) throw new Error('Keine Bilddatei ausgewählt.');
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Bild konnte nicht gelesen werden.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Bildformat wird nicht unterstützt.'));
    el.src = dataUrl;
  });

  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const scale = Math.min(1, maxEdge / Math.max(w, h, 1));
  const tw = Math.max(1, Math.round(w * scale));
  const th = Math.max(1, Math.round(h * scale));

  const canvas = document.createElement('canvas');
  canvas.width = tw;
  canvas.height = th;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, tw, th);

  const outDataUrl = canvas.toDataURL('image/jpeg', quality);
  const base64Data = outDataUrl.split(',')[1] || '';
  return { base64Data, mimeType: 'image/jpeg', dataUrl: outDataUrl, width: tw, height: th };
}

/**
 * Analysiert ein Pfandflaschen-Foto mit dem konfigurierten KI-Anbieter (Gemini oder OpenAI).
 */
export async function analyzeDepositImage({ base64Data, mimeType = 'image/jpeg', aiConfig = null } = {}) {
  const cfg = aiConfig || getAiConfig();
  if (!cfg.apiKey) throw new Error('Kein KI-API-Key hinterlegt.');
  if (!base64Data) throw new Error('Kein Bild zum Analysieren vorhanden.');

  const prompt = buildDepositPrompt();
  const maxAttempts = 3;
  let rawText = '';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      if (cfg.provider === 'gemini') {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
        const res = await fetch(url, {
          method: 'POST',
          signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              parts: [
                { text: prompt },
                { inlineData: { mimeType, data: base64Data } }
              ]
            }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.1 }
          })
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          const msg = errBody?.error?.message || `Gemini HTTP ${res.status}`;
          const transient = res.status === 429 || res.status === 503 || res.status === 500 || /high demand|overloaded|resource exhausted|unavailable/i.test(msg);
          if (transient && attempt < maxAttempts) {
            await new Promise(r => setTimeout(r, 1500 * attempt));
            continue;
          }
          if (transient) throw new Error('KI-Modell aktuell stark ausgelastet. Bitte kurz warten oder Positionen manuell erfassen.');
          throw new Error(msg);
        }
        const data = await res.json();
        rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        break;
      } else {
        const dataUrl = `data:${mimeType};base64,${base64Data}`;
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          signal: ctrl.signal,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${cfg.apiKey}`
          },
          body: JSON.stringify({
            model: cfg.model,
            temperature: 0.1,
            response_format: { type: 'json_object' },
            messages: [{
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: dataUrl } }
              ]
            }]
          })
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          const msg = errBody?.error?.message || `OpenAI HTTP ${res.status}`;
          const transient = res.status === 429 || res.status === 503 || res.status === 500 || /overloaded|rate limit|server_error/i.test(msg);
          if (transient && attempt < maxAttempts) {
            await new Promise(r => setTimeout(r, 1500 * attempt));
            continue;
          }
          if (transient) throw new Error('KI-Modell aktuell stark ausgelastet. Bitte kurz warten oder Positionen manuell erfassen.');
          throw new Error(msg);
        }
        const data = await res.json();
        rawText = data?.choices?.[0]?.message?.content || '';
        break;
      }
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('KI-Bildanalyse Zeitüberschreitung (30 s).');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  const parsed = parseJsonResponse(rawText);
  return normalizeDepositResult(parsed);
}
