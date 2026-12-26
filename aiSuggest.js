// aiSuggest.js – Multi-Provider KI-Adapter (BYOK) für Stash: Gemini, Anthropic Claude, OpenAI.
// API-Keys werden lokal im Browser (localStorage) gespeichert und bei Logout aufgeräumt.
const STORAGE_KEY = 'stash_ai_config_v1';

export const AI_DEFAULTS = {
  gemini: {
    label: 'Google Gemini (Empfohlen · Free Tier)',
    model: 'gemini-3.5-flash-lite',
    placeholder: 'AIza…',
    portalUrl: 'https://aistudio.google.com/apikey',
    portalName: 'Google AI Studio',
    billingNote: 'Kostenlos nutzbar: Google bietet ein kostenloses Free Tier (mit fairen Ratenlimits) – in der Regel ohne Kreditkarte und ohne Abo. Billing ist nur optional für sehr hohe Limits nötig.',
    browserNote: 'Direkter Browser-Aufruf wird von Google unterstützt.'
  },
  anthropic: {
    label: 'Anthropic Claude',
    model: 'claude-sonnet-4-20250514',
    placeholder: 'sk-ant-…',
    portalUrl: 'https://console.anthropic.com/settings/keys',
    portalName: 'Anthropic Console',
    billingNote: 'Wichtig: Ein Claude-Pro-Abo ist getrennt von der API. Für die API-Nutzung wird separates Prepaid-Guthaben benötigt.',
    browserNote: 'Nutzt den Header „anthropic-dangerous-direct-browser-access: true“ für direkte Browser-Requests.'
  },
  openai: {
    label: 'OpenAI ChatGPT',
    model: 'gpt-4o-mini',
    placeholder: 'sk-…',
    portalUrl: 'https://platform.openai.com/api-keys',
    portalName: 'OpenAI Platform',
    billingNote: 'Wichtig: ChatGPT Plus ist getrennt von der OpenAI API. Für API-Aufrufe ist ein eigenes API-Guthaben nötig.',
    browserNote: 'Direkter Browser-Aufruf wird per Bearer-Token unterstützt.'
  }
};

function normalizeProvider(provider) {
  const v = String(provider || '').trim().toLowerCase();
  if (v === 'anthropic' || v === 'claude') return 'anthropic';
  if (v === 'openai' || v === 'chatgpt') return 'openai';
  return 'gemini';
}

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
    const provider = normalizeProvider(p.provider);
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
  const prov = normalizeProvider(provider);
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

export function formatAiError(err, provider = 'gemini', status = 0) {
  const prov = normalizeProvider(provider);
  const label = (AI_DEFAULTS[prov] || AI_DEFAULTS.gemini).label;
  const raw = String(err?.message || err || '').trim();
  const st = Number(status || err?.status || 0);
  if (st === 401 || /invalid.*key|api[_ ]?key.*invalid|unauthorized|authentication/i.test(raw)) {
    return `${label}: API-Key ungültig oder abgelaufen (HTTP 401). Bitte unter Konten → KI-Vorschläge prüfen.`;
  }
  if (st === 402 || /credit|billing|insufficient_quota|quota.*exceeded/i.test(raw)) {
    return `${label}: Kein API-Guthaben oder Limit erreicht. Hinweis: ChatGPT Plus / Claude Pro ist getrennt vom API-Billing.`;
  }
  if (st === 403) {
    return `${label}: Zugriff verweigert (HTTP 403). Bitte Key-Berechtigungen und Billing prüfen.`;
  }
  if (st === 429) {
    return `${label}: Rate Limit erreicht (HTTP 429). Bitte kurz warten und erneut versuchen.`;
  }
  if (/failed to fetch|cors|networkerror|load failed/i.test(raw)) {
    return `${label}: Direkter Browser-Aufruf blockiert oder offline (CORS/Netzwerkfehler).`;
  }
  if (/abort|timeout|zeitüberschreitung/i.test(raw)) {
    return `${label}: Zeitüberschreitung bei der Anfrage.`;
  }
  return raw ? `${label}: ${raw}` : `${label}: Unbekannter Fehler.`;
}

function normalizeImageInput(img) {
  if (!img) return null;
  if (typeof img === 'string') {
    const m = img.match(/^data:([^;]+);base64,(.+)$/);
    if (m) return { mimeType: m[1], base64: m[2] };
    return { mimeType: 'image/jpeg', base64: img };
  }
  const b64 = img.base64 || img.data || '';
  if (!b64) return null;
  return {
    mimeType: img.mimeType || img.mime_type || 'image/jpeg',
    base64: String(b64).replace(/^data:[^;]+;base64,/, '')
  };
}

/**
 * Einheitlicher Multi-Provider KI-Call (Text, JSON-Mode & Vision) für Gemini, Anthropic Claude und OpenAI.
 */
export async function aiGenerate({
  prompt = '',
  system = '',
  images = [],
  jsonMode = false,
  temperature = 0.1,
  maxTokens = 2048,
  timeoutMs = 20000,
  overrideConfig = null
} = {}) {
  const cfg = overrideConfig
    ? {
        provider: normalizeProvider(overrideConfig.provider),
        apiKey: String(overrideConfig.apiKey || '').trim(),
        model: String(overrideConfig.model || '').trim() || AI_DEFAULTS[normalizeProvider(overrideConfig.provider)].model
      }
    : getAiConfig();

  if (!cfg.apiKey) {
    const err = new Error('Kein KI-API-Key hinterlegt. Bitte unter Konten → KI-Vorschläge einen Key für Gemini, Claude oder OpenAI eintragen.');
    err.code = 'MISSING_AI_KEY';
    throw err;
  }

  const normImages = (Array.isArray(images) ? images : []).map(normalizeImageInput).filter(Boolean);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    if (cfg.provider === 'gemini') {
      const parts = [];
      normImages.forEach(im => parts.push({ inlineData: { mimeType: im.mimeType, data: im.base64 } }));
      if (prompt) parts.push({ text: prompt });
      const body = {
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature,
          maxOutputTokens: maxTokens,
          ...(jsonMode ? { responseMimeType: 'application/json' } : {})
        }
      };
      if (system) body.systemInstruction = { parts: [{ text: system }] };
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        const e = new Error(formatAiError(errBody?.error?.message || `HTTP ${res.status}`, 'gemini', res.status));
        e.status = res.status;
        throw e;
      }
      const data = await res.json();
      const text = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
      return { text, raw: data, provider: 'gemini', model: cfg.model };
    }

    if (cfg.provider === 'anthropic') {
      const content = [];
      normImages.forEach(im => {
        content.push({
          type: 'image',
          source: { type: 'base64', media_type: im.mimeType, data: im.base64 }
        });
      });
      const finalPrompt = jsonMode
        ? `${prompt}\n\nAntworte ausschließlich mit validem JSON ohne Markdown-Codeblöcke.`
        : prompt;
      if (finalPrompt) content.push({ type: 'text', text: finalPrompt });
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': cfg.apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true'
        },
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: maxTokens,
          temperature,
          ...(system ? { system } : {}),
          messages: [{ role: 'user', content }]
        })
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        const e = new Error(formatAiError(errBody?.error?.message || `HTTP ${res.status}`, 'anthropic', res.status));
        e.status = res.status;
        throw e;
      }
      const data = await res.json();
      const text = (Array.isArray(data?.content) ? data.content : [])
        .filter(c => c?.type === 'text')
        .map(c => c.text || '')
        .join('');
      return { text, raw: data, provider: 'anthropic', model: cfg.model };
    }

    const userContent = [];
    if (prompt) userContent.push({ type: 'text', text: prompt });
    normImages.forEach(im => {
      userContent.push({
        type: 'image_url',
        image_url: { url: `data:${im.mimeType};base64,${im.base64}` }
      });
    });
    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: normImages.length ? userContent : prompt });
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature,
        max_tokens: maxTokens,
        messages,
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {})
      })
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const e = new Error(formatAiError(errBody?.error?.message || `HTTP ${res.status}`, 'openai', res.status));
      e.status = res.status;
      throw e;
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content || '';
    return { text, raw: data, provider: 'openai', model: cfg.model };
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error(formatAiError('Zeitüberschreitung', cfg.provider, 408));
    if (e?.status) throw e;
    throw new Error(formatAiError(e, cfg.provider));
  } finally {
    clearTimeout(timer);
  }
}

export async function aiGeminiGenerateRaw({ model, body, apiKey, timeoutMs = 25000 } = {}) {
  const cfg = getAiConfig();
  const key = String(apiKey || (cfg.provider === 'gemini' ? cfg.apiKey : '')).trim();
  if (!key) {
    const err = new Error('Kein Gemini-API-Key hinterlegt.');
    err.code = 'MISSING_AI_KEY';
    throw err;
  }
  const mdl = String(model || cfg.model || AI_DEFAULTS.gemini.model).trim();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mdl)}:generateContent?key=${encodeURIComponent(key)}`;
    return await fetch(url, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function aiTestConnection(overrideConfig = null) {
  const r = await aiGenerate({
    prompt: 'Antworte nur mit OK.',
    maxTokens: 16,
    temperature: 0,
    timeoutMs: 15000,
    overrideConfig
  });
  return { ok: Boolean(r.text), provider: r.provider, model: r.model, reply: String(r.text || '').trim().slice(0, 40) };
}

export function renderAiHowToHtml() {
  return `
    <div class="space-y-1.5 pt-1 text-[11px]">
      <div class="rounded-lg bg-emerald-500/10 border border-emerald-500/25 px-3 py-2 text-emerald-200 leading-relaxed">
        💡 <strong>Tipp für den Start:</strong> Ohne OpenAI-/Claude-API-Guthaben kannst du einfach den <strong>kostenlosen Google-Gemini-Key</strong> (Free Tier in Google AI Studio) nutzen.
      </div>
      ${Object.entries(AI_DEFAULTS).map(([id, p]) => {
        const isFree = id === 'gemini';
        const step1 = isFree
          ? 'Mit normalem Google-Konto anmelden → „Create API key“ klicken → Key kopieren (i. d. R. sofort kostenlos aktiv).'
          : 'öffnen, API-Key anlegen und kopieren.';
        return `
        <details class="rounded-lg bg-zinc-950/70 border ${isFree ? 'border-emerald-500/30' : 'border-zinc-800'} px-3 py-2 text-zinc-300" ${isFree ? 'open' : ''}>
          <summary class="cursor-pointer font-medium ${isFree ? 'text-emerald-300' : 'text-zinc-200'} select-none">${p.label} – Kurzanleitung</summary>
          <div class="mt-1.5 space-y-1 text-zinc-400 leading-relaxed">
            <p><strong class="text-zinc-200">1. Key erstellen:</strong> <a href="${p.portalUrl}" target="_blank" rel="noopener noreferrer" class="text-emerald-400 underline decoration-dotted hover:text-emerald-300">${p.portalName}</a> ${step1}</p>
            <p><strong class="text-zinc-200">2. Kosten / Billing vs. Abo:</strong> ${p.billingNote}</p>
            <p><strong class="text-zinc-200">3. Browser-Hinweis:</strong> ${p.browserNote}</p>
          </div>
        </details>
      `;
      }).join('')}
      <p class="text-[10px] text-zinc-500 leading-relaxed">
        🔒 <strong class="text-zinc-400">Datenschutz:</strong> Dein API-Key wird lokal im Browser (<code class="text-zinc-400">localStorage</code>) gespeichert, niemals im Repository oder für andere Nutzer sichtbar, und beim Abmelden entfernt.
      </p>
    </div>
  `;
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

  const { text: rawText } = await aiGenerate({
    prompt,
    jsonMode: true,
    temperature: 0.1,
    timeoutMs: 15000
  });

  const parsed = parseJsonResponse(rawText);
  return normalizeAiSuggestion(parsed, {
    amount,
    costObjects,
    validAccountIds,
    closedCoIds
  });
}
