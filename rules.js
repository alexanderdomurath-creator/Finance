// Stash: Stichwortregeln – schlagen für Positionen aus PayPal-/Amazon-Dateien ein Konto vor und lernen aus bestätigten Splits.
// DOM-/netzwerkfrei – im Browser global `FinRules`, in Node per require().
// Regel = { keyword, account_id, hits, source: 'manual' | 'learned' }
//  • learned: ganzes Wort (≥ 4 Zeichen), Treffer = Wort kommt in der Beschreibung vor; hits zählt bestätigte Zuordnungen.
//  • manual:  beliebiger Text (auch mehrere Wörter), Treffer = Teilstring; zählt zehnfach und überstimmt damit Gelerntes.
(function (root) {
  'use strict';

  const STOP = new Set(('amazon paypal europe zahlung zahlungen bestellung rechnung artikel produkt set pack stück stueck ' +
    'schwarz weiss weiß blau rot grün gruen grau silber mit und für fuer von der die das den dem des ein eine einen ' +
    'inkl zubehör zubehoer größe groesse neue neu original premium online shop store gmbh ohg ltd').split(/\s+/));

  const norm = s => String(s || '').toLowerCase().normalize('NFC');

  // Wörter einer Beschreibung: Buchstaben/Ziffern, ≥ 4 Zeichen, nicht rein numerisch, keine Füllwörter
  function tokens(text) {
    const out = new Set();
    for (const t of norm(text).split(/[^\p{L}\p{N}]+/u)) {
      if (t.length >= 4 && !/^\d+$/.test(t) && !STOP.has(t)) out.add(t);
    }
    return [...out];
  }

  // Bestes Konto für eine Beschreibung oder null (kein Treffer / Gleichstand). { account_id, keywords[] }
  function suggest(text, rules) {
    const low = norm(text), toks = new Set(tokens(text));
    const score = new Map(), kws = new Map();
    for (const r of rules || []) {
      const manual = r.source === 'manual';
      const kw = norm(r.keyword);
      if (!kw || !(manual ? low.includes(kw) : toks.has(kw))) continue;
      score.set(r.account_id, (score.get(r.account_id) || 0) + (manual ? 10 : 1) * Math.max(1, Number(r.hits) || 1));
      (kws.get(r.account_id) || kws.set(r.account_id, []).get(r.account_id)).push(kw);
    }
    const ranked = [...score.entries()].sort((a, b) => b[1] - a[1]);
    if (!ranked.length || (ranked[1] && ranked[1][1] === ranked[0][1])) return null;
    return { account_id: ranked[0][0], keywords: kws.get(ranked[0][0]) };
  }

  // Zeilen zum Speichern (Upsert auf keyword + account_id) für eine bestätigte Zuordnung Beschreibung → Konto.
  function learn(text, accountId, rules) {
    if (!accountId) return [];
    const rows = [];
    for (const kw of tokens(text)) {
      const ex = (rules || []).find(r => r.keyword === kw && r.account_id === accountId);
      if (ex && ex.source === 'manual') continue;
      rows.push({ keyword: kw, account_id: accountId, hits: (ex ? Number(ex.hits) || 0 : 0) + 1, source: 'learned' });
    }
    return rows;
  }

  // Feste Händler-Standardkonten (manualCostObject: Kontierungsobjekt nie automatisch vorbelegen)
  const MERCHANT_DEFAULTS = [
    { pattern: /\bdb\s*vertrieb\b/i, account_id: '4420', manualCostObject: true }
  ];

  function merchantDefault(merchantName) {
    const s = String(merchantName || '').trim();
    if (!s) return null;
    const hit = MERCHANT_DEFAULTS.find(m => m.pattern.test(s));
    return hit ? { account_id: hit.account_id, manualCostObject: Boolean(hit.manualCostObject) } : null;
  }

  const api = { tokens, suggest, learn, merchantDefault };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FinRules = api;
})(typeof window !== 'undefined' ? window : globalThis);
