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

/**
 * Erstellt den Prompt für die KI-Kontierung inklusive Kostenstellen, Innenaufträgen und Profit Centern.
 */
export function buildAiPrompt({
  merchantName = '',
  purpose = '',
  amount = 0,
  postingDate = '',
  accounts = [],
  costObjects = [],
  validAccountIds = new Set(),
  closedCoIds = new Set()
}) {
  const isOutflow = Number(amount) >= 0; // Gegenposition: >= 0 Ausgabe, < 0 Einnahme
  const accLines = accounts
    .filter(a => validAccountIds.has(a.id) && a.id !== '4990')
    .map(a => `${a.id}: ${a.name}${a.account_class ? ` [${a.account_class}]` : ''}`)
    .join('\n');

  const openCos = costObjects.filter(c => c.status !== 'CLOSED' && !closedCoIds.has(c.id));
  const ccById = new Map(costObjects.filter(c => c.type === 'COST_CENTER').map(c => [c.id, c]));
  const coLines = openCos.map(c => formatCostObjectLine(c, ccById)).join('\n');

  const coInstruction = isOutflow
    ? 'Kontierungsregeln für Ausgaben: Ordne möglichst eine passende Kostenstelle oder – falls ein konkreter Innenauftrag thematisch und zeitlich (Monat/Jahr zum Buchungsdatum) passt – einen passenden Innenauftrag zu. Für Ausgaben kein Profit Center wählen. Nur "" zurückgeben, wenn keines der Objekte sinnvoll passt.'
    : 'Kontierungsregeln für Einnahmen/Erlöse: Ordne bei Erlösen (Ertragskonto) möglichst ein passendes Profit Center zu. Bei einer reinen Ausgaben-Erstattung auf ein Aufwandskonto stattdessen die zugehörige Kostenstelle oder den Innenauftrag wählen. Nur "" zurückgeben, wenn keines der Objekte sinnvoll passt.';

  return [
    'Du bist ein präziser Buchhaltungs-Assistent für eine private/geschäftliche Einnahmen-Ausgaben-Buchführung (SKR-ähnlich).',
    'Ordne den folgenden offenen Bankumsatz (Klärkonto 4990) dem passendsten Konto aus dem Kontenrahmen sowie – sofern Kontierungsobjekte vorhanden sind – dem passendsten Kontierungsobjekt (Kostenstelle, Innenauftrag oder bei Erlösen Profit Center) zu.',
    'Antworte ausschließlich als JSON-Objekt mit genau diesen Feldern:',
    '{"account_id": "<Konto-ID oder leer>", "cost_object_id": "<UUID aus Kontierungsobjekten oder leer>", "accrual_months": 1, "reason": "<kurze deutsche Begründung max. 60 Zeichen>"}',
    '',
    `Umsatzart: ${isOutflow ? 'Ausgabe (Aufwand/Vermögen)' : 'Einnahme (Erlös/Ertrag/Erstattung)'}`,
    postingDate ? `Buchungsdatum: ${postingDate}` : '',
    `Betrag: ${Math.abs(Number(amount) || 0).toFixed(2)} EUR`,
    `Empfänger/Händler: ${maskIbans(merchantName) || '(unbekannt)'}`,
    `Verwendungszweck: ${maskIbans(purpose) || '(leer)'}`,
    '',
    'Kontenrahmen:',
    accLines,
    coLines ? `\nKontierungsobjekte (UUID vor dem "|" verwenden):\n${coInstruction}\n${coLines}` : ''
  ].filter(Boolean).join('\n');
}

/**
 * Validiert und normalisiert die geparste KI-Antwort anhand gültiger Konten und offener Kontierungsobjekte.
 */
export function normalizeAiSuggestion(parsed, {
  amount = 0,
  costObjects = [],
  validAccountIds = new Set(),
  closedCoIds = new Set()
} = {}) {
  const accId = String(parsed?.account_id || '').trim();
  if (!accId || accId === '4990' || !validAccountIds.has(accId)) return null;

  const isOutflow = Number(amount) >= 0;
  const openCos = costObjects.filter(c => c.status !== 'CLOSED' && !closedCoIds.has(c.id));
  const coRaw = String(parsed?.cost_object_id || parsed?.profit_center_id || '').trim();
  const coMatch = openCos.find(c => c.id === coRaw || c.code === coRaw);
  const coValid = coMatch && !(isOutflow && coMatch.type === 'PROFIT_CENTER') ? coMatch.id : '';
  const accrual = Math.max(1, parseInt(parsed?.accrual_months, 10) || 1);
  const reason = String(parsed?.reason || 'KI-Vorschlag').trim().slice(0, 80);

  return {
    account_id: accId,
    cost_object_id: coValid,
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
