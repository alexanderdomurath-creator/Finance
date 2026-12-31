// Optionale Supabase Edge Function: CORS-freier Proxy für ETF-/Wertpapierkurse (Yahoo Finance Chart API)
// Deployment (optional): supabase functions deploy etf-quotes
// Request:  POST { symbols: ["VWCE.DE", "EUNL.DE"] }
// Response: { quotes: { "VWCE.DE": { price: 123.45, currency: "EUR", timestamp: "2026-12-31T..." } }, errors: { ... } }

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

async function fetchYahooQuote(symbol: string) {
  const clean = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9.\-^=]{1,20}$/.test(clean)) {
    throw new Error('Ungültiges Ticker-Symbol');
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(clean)}?interval=1d&range=5d`;
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; StashPortfolio/1.0)',
        Accept: 'application/json'
      }
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    const result = data?.chart?.result?.[0];
    const meta = result?.meta;
    const rawPrice = meta?.regularMarketPrice ?? meta?.chartPreviousClose;
    const price = Number(rawPrice);
    if (!Number.isFinite(price) || price <= 0) {
      throw new Error('Kein gültiger Kurs in Antwort');
    }
    const marketTime = Number(meta?.regularMarketTime);
    const timestamp = Number.isFinite(marketTime) && marketTime > 0
      ? new Date(marketTime * 1000).toISOString()
      : new Date().toISOString();
    return {
      price,
      currency: String(meta?.currency || 'EUR').toUpperCase(),
      timestamp
    };
  } finally {
    clearTimeout(timer);
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
    });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const rawSymbols = Array.isArray(body?.symbols) ? body.symbols : [];
    const symbols = [...new Set(rawSymbols.map((s: unknown) => String(s || '').trim().toUpperCase()).filter(Boolean))].slice(0, 40);

    if (!symbols.length) {
      return new Response(JSON.stringify({ quotes: {}, errors: {} }), {
        status: 200,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
      });
    }

    const quotes: Record<string, { price: number; currency: string; timestamp: string }> = {};
    const errors: Record<string, string> = {};

    await Promise.all(
      symbols.map(async (symbol) => {
        try {
          quotes[symbol] = await fetchYahooQuote(symbol);
        } catch (err) {
          errors[symbol] = err instanceof Error ? err.message : String(err);
        }
      })
    );

    return new Response(JSON.stringify({ quotes, errors }), {
      status: 200,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
      {
        status: 500,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
      }
    );
  }
});
