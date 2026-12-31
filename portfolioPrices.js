// portfolioPrices.js – Kursabfrage-Adapter für den Depot-Tab (optional, manuell ausgelöst)
// Unterstützt:
//  - 'edge_yahoo'   : Supabase Edge Function `etf-quotes` (CORS-freier Proxy für Yahoo Finance Chart API)
//  - 'twelvedata'   : Twelve Data API mit eigenem API-Key aus localStorage
//  - 'alphavantage' : Alpha Vantage API mit eigenem API-Key aus localStorage
//  - 'manual'       : Nur manuelle Pflege (kein Netzwerkabruf)
//
// Wichtig: Niemals Secrets/API-Keys im Repo speichern; niemals gespeicherte Kurse mit null/Fehlern überschreiben.

const QUOTE_CFG_KEY = 'stash.portfolioQuoteCfg.v1';

export const QUOTE_PROVIDERS = [
  { id: 'edge_yahoo', label: 'Yahoo Finance (via Supabase Edge Function)', needsKey: false },
  { id: 'twelvedata', label: 'Twelve Data (eigener API-Key)', needsKey: true },
  { id: 'alphavantage', label: 'Alpha Vantage (eigener API-Key)', needsKey: true },
  { id: 'manual', label: 'Nur manuell (keine API)', needsKey: false }
];

export function loadQuoteConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem(QUOTE_CFG_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      const provider = QUOTE_PROVIDERS.some(p => p.id === raw.provider) ? raw.provider : 'edge_yahoo';
      return {
        provider,
        apiKey: String(raw.apiKey || '').trim()
      };
    }
  } catch { /* fallback */ }
  return { provider: 'edge_yahoo', apiKey: '' };
}

export function saveQuoteConfig(cfg) {
  const provider = QUOTE_PROVIDERS.some(p => p.id === cfg?.provider) ? cfg.provider : 'edge_yahoo';
  const clean = {
    provider,
    apiKey: String(cfg?.apiKey || '').trim()
  };
  try { localStorage.setItem(QUOTE_CFG_KEY, JSON.stringify(clean)); } catch { /* ignore */ }
  return clean;
}

function normalizePrice(val) {
  if (window.FinPortfolio?.normalizeApiPrice) return window.FinPortfolio.normalizeApiPrice(val);
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!res.ok) {
      const msg = json?.error || json?.message || `HTTP ${res.status}`;
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchViaEdgeFunction(symbols, { supabaseUrl, supabaseAnonKey }) {
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('Supabase-URL für Edge-Function-Proxy fehlt.');
  }
  const url = `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/etf-quotes`;
  const data = await fetchJsonWithTimeout(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: supabaseAnonKey,
      Authorization: `Bearer ${supabaseAnonKey}`
    },
    body: JSON.stringify({ symbols })
  }, 12000);

  const out = {};
  const errors = {};
  const quotes = data?.quotes || {};
  for (const sym of symbols) {
    const q = quotes[sym];
    const price = normalizePrice(q?.price);
    if (price !== null) {
      out[sym] = {
        price,
        currency: String(q?.currency || 'EUR').toUpperCase(),
        timestamp: q?.timestamp || new Date().toISOString(),
        source: 'api'
      };
    } else {
      errors[sym] = data?.errors?.[sym] || 'Kein gültiger Kurs zurückgegeben';
    }
  }
  return { quotes: out, errors };
}

async function fetchViaTwelveData(symbols, apiKey) {
  if (!apiKey) throw new Error('Kein Twelve Data API-Key hinterlegt.');
  const out = {};
  const errors = {};
  for (const sym of symbols) {
    try {
      const url = `https://api.twelvedata.com/price?symbol=${encodeURIComponent(sym)}&apikey=${encodeURIComponent(apiKey)}`;
      const data = await fetchJsonWithTimeout(url, {}, 10000);
      if (data?.status === 'error') throw new Error(data.message || 'API-Fehler');
      const price = normalizePrice(data?.price);
      if (price === null) throw new Error('Kein gültiger Kurs');
      out[sym] = {
        price,
        currency: 'EUR',
        timestamp: new Date().toISOString(),
        source: 'api'
      };
    } catch (err) {
      errors[sym] = err?.message || String(err);
    }
  }
  return { quotes: out, errors };
}

async function fetchViaAlphaVantage(symbols, apiKey) {
  if (!apiKey) throw new Error('Kein Alpha Vantage API-Key hinterlegt.');
  const out = {};
  const errors = {};
  for (const sym of symbols) {
    try {
      const url = `https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${encodeURIComponent(sym)}&apikey=${encodeURIComponent(apiKey)}`;
      const data = await fetchJsonWithTimeout(url, {}, 10000);
      if (data?.Note) throw new Error('API-Limit erreicht (Rate-Limit).');
      const rawPrice = data?.['Global Quote']?.['05. price'];
      const price = normalizePrice(rawPrice);
      if (price === null) throw new Error('Kein gültiger Kurs');
      out[sym] = {
        price,
        currency: 'EUR',
        timestamp: new Date().toISOString(),
        source: 'api'
      };
    } catch (err) {
      errors[sym] = err?.message || String(err);
    }
  }
  return { quotes: out, errors };
}

/**
 * Ruft Kurse für Positionen mit hinterlegtem `ticker_symbol` ab.
 * Gibt strukturierte Ergebnisse zurück:
 *   { updated: [{ isin, symbol, price, currency, timestamp }], failed: [{ isin, symbol, reason }], skipped: [{ isin, name }], fallbackHint }
 */
export async function fetchLiveQuotes(positions = [], options = {}) {
  const cfg = options.config || loadQuoteConfig();
  if (cfg.provider === 'manual') {
    return {
      updated: [],
      failed: [],
      skipped: positions.map(p => ({ isin: p.isin, name: p.name, reason: 'Manueller Modus' })),
      fallbackHint: 'Automatische Kursabfrage ist auf „Nur manuell“ eingestellt.'
    };
  }

  const withTicker = [];
  const skipped = [];
  for (const p of positions || []) {
    const sym = String(p?.ticker_symbol || '').trim().toUpperCase();
    if (!sym) {
      skipped.push({ isin: p.isin, name: p.name, reason: 'Kein Ticker hinterlegt' });
    } else {
      withTicker.push({ ...p, ticker_symbol: sym });
    }
  }

  if (!withTicker.length) {
    return {
      updated: [],
      failed: [],
      skipped,
      fallbackHint: 'Hinterlege bei deinen Positionen ein Ticker-Symbol (z. B. VWCE.DE), um Live-Kurse abzurufen.'
    };
  }

  const symbols = [...new Set(withTicker.map(p => p.ticker_symbol))];
  let result;
  let fallbackHint = '';

  try {
    if (cfg.provider === 'edge_yahoo') {
      result = await fetchViaEdgeFunction(symbols, options);
    } else if (cfg.provider === 'twelvedata') {
      result = await fetchViaTwelveData(symbols, cfg.apiKey);
    } else if (cfg.provider === 'alphavantage') {
      result = await fetchViaAlphaVantage(symbols, cfg.apiKey);
    } else {
      throw new Error('Unbekannter Kursanbieter');
    }
  } catch (err) {
    const msg = String(err?.message || err);
    const isNetworkOrProxy = /failed to fetch|cors|network|abort|404|not found/i.test(msg);
    fallbackHint = cfg.provider === 'edge_yahoo' && isNetworkOrProxy
      ? 'Edge-Function-Proxy `etf-quotes` ist nicht erreichbar (noch nicht deployed oder offline/CORS). Kurse bleiben unverändert – bitte manuell pflegen oder einen eigenen API-Key (Twelve Data / Alpha Vantage) konfigurieren.'
      : `Kursabfrage fehlgeschlagen (${msg}). Bestehende Kurse wurden nicht überschrieben.`;
    return {
      updated: [],
      failed: withTicker.map(p => ({ isin: p.isin, symbol: p.ticker_symbol, reason: msg })),
      skipped,
      fallbackHint
    };
  }

  const updated = [];
  const failed = [];
  for (const p of withTicker) {
    const q = result.quotes[p.ticker_symbol];
    if (q && Number.isFinite(q.price) && q.price > 0) {
      updated.push({
        isin: p.isin,
        name: p.name,
        symbol: p.ticker_symbol,
        price: q.price,
        currency: q.currency || p.currency || 'EUR',
        timestamp: q.timestamp || new Date().toISOString()
      });
    } else {
      failed.push({
        isin: p.isin,
        name: p.name,
        symbol: p.ticker_symbol,
        reason: result.errors[p.ticker_symbol] || 'Kein Kurs verfügbar'
      });
    }
  }

  if (failed.length && !updated.length && !fallbackHint) {
    fallbackHint = 'Keine Kurse aktualisiert. Bestehende Kurse wurden beibehalten – bitte Ticker prüfen oder manuell pflegen.';
  }

  return { updated, failed, skipped, fallbackHint };
}
