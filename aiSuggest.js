// aiSuggest.js – Stufe 2: Optionale KI-Vorschläge für 4990-Klärfälle über eigenen API-Key im localStorage.
const STORAGE_KEY = 'stash_ai_config_v1';

export const AI_DEFAULTS = {
  gemini: { label: 'Google Gemini', model: 'gemini-3.5-flash-lite' },
  openai: { label: 'OpenAI', model: 'gpt-4o-mini' }
};

function normalizeGeminiModel(model) {
  const m = String(model || '').trim();
  if (!m || m === 'gemini-2.5-flash' || m === 'models/gemini-2.5-flash') {
    return AI_DEFAULTS.gemini.model;
  }
  return m;
}

export function getAiConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { provider: 'gemini', apiKey: '', model: AI_DEFAULTS.gemini.model };
    const p = JSON.parse(raw);
    const provider = p.provider === 'openai' ? 'openai' : 'gemini';
    const rawModel = String(p.model || AI_DEFAULTS[provider].model).trim() || AI_DEFAULTS[provider].model;
    return {
      provider,
      apiKey: String(p.apiKey || '').trim(),
      model: provider === 'gemini' ? normalizeGeminiModel(rawModel) : rawModel
    };
  } catch {
    return { provider: 'gemini', apiKey: '', model: AI_DEFAULTS.gemini.model };
  }
}

export function setAiConfig({ provider, apiKey, model }) {
  const prov = provider === 'openai' ? 'openai' : 'gemini';
  const rawModel = String(model || AI_DEFAULTS[prov].model).trim() || AI_DEFAULTS[prov].model;
  const cfg = {
    provider: prov,
    apiKey: String(apiKey || '').trim(),
    model: prov === 'gemini' ? normalizeGeminiModel(rawModel) : rawModel
  };
  if (!cfg.apiKey) localStorage.removeItem(STORAGE_KEY);
  else localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  return cfg;
}

export function clearAiConfig() {
  localStorage.removeItem(STORAGE_KEY);
}

const maskIbans = s => String(s || '').replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/gi, '[IBAN]');

function parseJsonResponse(text) {
  const cleaned = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
  return JSON.parse(cleaned);
}

/**
 * Formatiert ein Kontierungsobjekt (Kostenstelle, Innenauftrag, Profit Center) für den KI-Prompt.
 */
function formatCostObjectLine(c, ccById) {
  if (c.type === 'COST_CENTER') {
    return `${c.id} | ${c.code} – ${c.name} (Kostenstelle)`;
  }
  if (c.type === 'PROFIT_CENTER') {
    return `${c.id} | ${c.code} – ${c.name} (Profit Center)`;
  }
  if (c.type === 'INTERNAL_ORDER') {
    const parent = c.parent_cost_object_id ? ccById.get(c.parent_cost_object_id) : null;
    const period = c.period_year
      ? (c.period_month ? `${String(c.period_month).padStart(2, '0')}/${c.period_year}` : `${c.period_year}`)
      : '';
    const meta = ['Innenauftrag', parent ? `Kostenstelle: ${parent.code}` : '', period].filter(Boolean).join(', ');
    return `${c.id} | ${c.code} – ${c.name} (${meta})`;
  }
  return `${c.id} | ${c.code} – ${c.name} (${c.type || 'Kontierungsobjekt'})`;
}

const SUMMARY_ACCOUNT_IDS = new Set([
  '1000', '1100', '1300', '1400', '1900', '2000', '2100',
  '4300', '4400', '4500', '4600', '4700'
]);

function isAllocatableAccount(a, validAccountIds) {
  if (!a || !a.id) return false;
  const id = String(a.id);
  if (id === '4990' || SUMMARY_ACCOUNT_IDS.has(id)) return false;
  if (a.is_summary === true || a.allow_direct_posting === false) return false;
  return !validAccountIds || !validAccountIds.size || validAccountIds.has(id);
}

/**
 * Erstellt den kompakten Prompt für die Sachkonto-Zuordnung eines offenen 4990-Belegs.
 * Kostenstelle und Innenauftrag werden bewusst nicht per KI vorausgefüllt.
 */
export function buildAiPrompt({
  merchantName = '',
  purpose = '',
  amount = 0,
  postingDate = '',
  accounts = [],
  validAccountIds = new Set()
}) {
  const isOutflow = Number(amount) >= 0; // Gegenposition: >= 0 Ausgabe, < 0 Einnahme
  const accLines = accounts
    .filter(a => isAllocatableAccount(a, validAccountIds))
    .map(a => `${a.id}: ${a.name}${a.account_class ? ` [${a.account_class}]` : ''}`)
    .join('\n');

  return [
    'Du bist ein präziser Buchhaltungs-Assistent für eine private/geschäftliche Einnahmen-Ausgaben-Buchführung (SKR-ähnlich).',
    'Ordne den folgenden offenen Bankumsatz (Klärkonto 4990) ausschließlich dem passendsten bebuchbaren Sachkonto aus dem Kontenrahmen zu.',
    'Wähle niemals Sammelkonten (z. B. 1000, 1100, 1300, 1400, 1900, 2000, 2100, 4300, 4400, 4500, 4600, 4700) oder 4990.',
    'Antworte ausschließlich als JSON-Objekt mit genau diesen Feldern:',
    '{"account_id": "<Konto-ID oder leer>", "accrual_months": 1, "reason": "<kurze deutsche Begründung max. 60 Zeichen>"}',
    '',
    `Umsatzart: ${isOutflow ? 'Ausgabe (Aufwand/Vermögen)' : 'Einnahme (Erlös/Ertrag/Erstattung)'}`,
    postingDate ? `Buchungsdatum: ${postingDate}` : '',
    `Betrag: ${Math.abs(Number(amount) || 0).toFixed(2)} EUR`,
    `Empfänger/Händler: ${maskIbans(merchantName) || '(unbekannt)'}`,
    `Verwendungszweck: ${maskIbans(purpose) || '(leer)'}`,
    '',
    'Bebuchbare Sachkonten:',
    accLines
  ].filter(Boolean).join('\n');
}

/**
 * Validiert und normalisiert die geparste KI-Antwort anhand gültiger, direkt bebuchbarer Konten.
 * Kostenstelle / Innenauftrag bleiben immer leer (manuelle Zuordnung).
 */
export function normalizeAiSuggestion(parsed, {
  validAccountIds = new Set()
} = {}) {
  const accId = String(parsed?.account_id || '').trim();
  if (!accId || accId === '4990' || SUMMARY_ACCOUNT_IDS.has(accId) || !validAccountIds.has(accId)) return null;

  const accrual = Math.max(1, parseInt(parsed?.accrual_months, 10) || 1);
  const reason = String(parsed?.reason || 'KI-Vorschlag').trim().slice(0, 80);

  return {
    account_id: accId,
    cost_object_id: '',
    accrual_months: accrual,
    confidence: 'KI',
    reasons: [reason],
    source: 'ai'
  };
}

/**
 * Fragt das konfigurierte LLM nach einem Kontierungs-Vorschlag für einen offenen 4990-Beleg.
 * Gibt null zurück, wenn kein gültiges Konto vorgeschlagen wurde.
 */
export async function suggestWithAi({
  merchantName = '',
  purpose = '',
  amount = 0,
  postingDate = '',
  accounts = [],
  costObjects = [],
  validAccountIds = new Set(),
  closedCoIds = new Set()
}) {
  const cfg = getAiConfig();
  if (!cfg.apiKey) throw new Error('Kein KI-API-Key hinterlegt.');

  const prompt = buildAiPrompt({
    merchantName,
    purpose,
    amount,
    postingDate,
    accounts,
    costObjects,
    validAccountIds,
    closedCoIds
  });

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  let rawText = '';

  try {
    if (cfg.provider === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.1 }
        })
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error?.message || `Gemini HTTP ${res.status}`);
      }
      const data = await res.json();
      rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } else {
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
          messages: [{ role: 'user', content: prompt }]
        })
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error?.message || `OpenAI HTTP ${res.status}`);
      }
      const data = await res.json();
      rawText = data?.choices?.[0]?.message?.content || '';
    }
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('KI-Anfrage Zeitüberschreitung (15 s).');
    throw e;
  } finally {
    clearTimeout(timer);
  }

  const parsed = parseJsonResponse(rawText);
  return normalizeAiSuggestion(parsed, {
    amount,
    costObjects,
    validAccountIds,
    closedCoIds
  });
}
