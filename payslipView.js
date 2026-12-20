// payslipView.js – SAP-PDF-Import, Vorschau-Modal, Bank-Abgleich & Gehalts-Übersicht.
import { callWithRetry } from './ledger.js?v=20261220-001';
import { getAiConfig } from './aiSuggest.js?v=20261220-001';
import { confirmDialog } from './confirmDialog.js?v=20261220-001';

const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_WORKER_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
let pdfJsPromise = null;

function loadPdfJs() {
  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;
    return Promise.resolve(window.pdfjsLib);
  }
  if (pdfJsPromise) return pdfJsPromise;
  pdfJsPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = PDFJS_CDN;
    s.async = true;
    s.onload = () => {
      if (!window.pdfjsLib) {
        pdfJsPromise = null;
        reject(new Error('pdf.js konnte nicht initialisiert werden.'));
        return;
      }
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;
      resolve(window.pdfjsLib);
    };
    s.onerror = () => {
      pdfJsPromise = null;
      reject(new Error('pdf.js konnte nicht vom CDN geladen werden.'));
    };
    document.head.appendChild(s);
  });
  return pdfJsPromise;
}

const numVal = (v) => {
  const n = parseFloat(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

async function extractPayslipWithAi(sanitizedText) {
  const cfg = getAiConfig();
  if (!cfg.apiKey) throw new Error('Kein KI-API-Key in den Einstellungen hinterlegt.');

  const prompt = [
    'Extrahiere aus dieser deutschen SAP-Gehaltsabrechnung (Text) alle Werte vollständig als reines JSON-Objekt ohne Markdown.',
    'Felder: period (YYYY-MM), pay_date (YYYY-MM-DD oder null), employer (string), tax_class (string, z.B. "1"),',
    'gross_base, gross_bonus, gross_benefit, gross_total, tax_income, tax_soli, tax_church,',
    'sv_kv, sv_rv, sv_av, sv_pv, other_deductions, other_additions, net_statutory, net_payout (alle Beträge als positive Zahlen mit Punkt als Dezimaltrennzeichen, 0 wenn nicht vorhanden),',
    'line_items (Array von { label, amount, category } für alle erkannten Lohnarten/Abzüge/Zuschüsse; Betrag bei Abzügen negativ, sonst positiv).',
    'Wichtig: Überspringe keine Netto-Abzüge/Zuschüsse (z.B. bAV, VL, Sachbezug, Firmenwagen, Deutschlandticket, Kantine, Erstattungen) und keine kumulierten Vorjahreswerte einrechnen.',
    '',
    'Text:',
    sanitizedText.slice(0, 24000)
  ].join('\n');

  const fetchWithRetry = async (url, init) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(url, init);
      if (res.ok) return res;
      if ((res.status === 503 || res.status === 429) && attempt < 2) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        continue;
      }
      if (res.status === 503) {
        throw new Error(`${cfg.provider === 'openai' ? 'OpenAI' : 'Gemini'}-Server aktuell überlastet (503) – bitte gleich noch einmal versuchen.`);
      }
      throw new Error(`${cfg.provider === 'openai' ? 'OpenAI' : 'Gemini'}-Fehler (${res.status})`);
    }
  };

  let raw = '';
  if (cfg.provider === 'openai') {
    const res = await fetchWithRetry('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [{ role: 'user', content: prompt }]
      })
    });
    const data = await res.json();
    raw = data?.choices?.[0]?.message?.content || '';
  } else {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
    const res = await fetchWithRetry(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json' }
      })
    });
    const data = await res.json();
    raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }

  const cleaned = String(raw).trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  const jsonSlice = (start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned)
    .replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(jsonSlice);
}

export function createPayslipView(ctx) {
  const { sb, $, esc, eur, CARD, INPUT, toast, fetchAll, getPaymentAccounts, ledger, refreshOpenBadge } = ctx;
  let cachedPayslips = [];
  let cachedInflows = [];
  let tableMissing = false;

  async function loadPayslips() {
    tableMissing = false;
    try {
      const { data, error } = await callWithRetry(
        () => sb.from('fin_payslips').select('*').order('period', { ascending: false }),
        { label: 'Gehaltsabrechnungen laden' }
      );
      if (error) throw error;
      cachedPayslips = data || [];
    } catch (e) {
      const msg = String(e?.message || e || '');
      if (/fin_payslips|does not exist|42P01|PGRST205/i.test(msg)) {
        tableMissing = true;
        cachedPayslips = [];
      } else {
        throw e;
      }
    }
    return cachedPayslips;
  }

  async function loadBankInflows() {
    const payIds = new Set(getPaymentAccounts().map((a) => a.id));
    if (!payIds.size) { cachedInflows = []; return []; }
    const docs = await fetchAll(() =>
      sb.from('fin_documents')
        .select('id, posting_date, description, status, fin_document_items(account_id, amount)')
        .neq('status', 'reversed')
        .order('posting_date', { ascending: false })
        .limit(1000)
    );
    const inflows = [];
    for (const d of docs || []) {
      const items = d.fin_document_items || [];
      const bankItem = items.find((it) => payIds.has(it.account_id) && Number(it.amount) > 0);
      if (!bankItem) continue;
      const catItem = items.find((it) => it !== bankItem);
      inflows.push({
        id: d.id,
        posting_date: d.posting_date,
        amount: Number(bankItem.amount),
        text: d.description || '',
        account_id: bankItem.account_id,
        category_account_id: catItem ? catItem.account_id : ''
      });
    }
    cachedInflows = inflows;
    return inflows;
  }

  function renderMatchBadge(match, payslip = null) {
    if (!match || match.status === 'unmatched') {
      if (payslip?.matched_document_id) {
        return '<span class="px-2 py-0.5 rounded-full text-[11px] bg-sky-500/15 text-sky-300 border border-sky-500/30">Beleg gebucht (1900)</span>';
      }
      return '<span class="px-2 py-0.5 rounded-full text-[11px] bg-zinc-800 text-zinc-400 border border-zinc-700">Kein Bankeingang gefunden</span>';
    }
    if (match.status === 'matched_3000') {
      return '<span class="px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">✓ Abgeglichen (3000)</span>';
    }
    if (match.status === 'matched_4990') {
      return '<span class="px-2 py-0.5 rounded-full text-[11px] bg-amber-500/15 text-amber-300 border border-amber-500/30">Bankeingang offen (4990)</span>';
    }
    if (match.status === 'amount_mismatch') {
      const diff = Number(match.amtDiff) || 0;
      return `<span class="px-2 py-0.5 rounded-full text-[11px] bg-red-500/15 text-red-300 border border-red-500/30">Abweichung ${diff >= 0 ? '+' : ''}${eur(diff)}</span>`;
    }
    return `<span class="px-2 py-0.5 rounded-full text-[11px] bg-zinc-800 text-zinc-200 border border-zinc-700">Konto ${esc(match.matched?.category_account_id || '?')}</span>`;
  }

  async function renderPayslipSection(container) {
    if (!container) return;
    if (window.FinPrivacy?.isSalaryHidden()) {
      container.innerHTML = '';
      return;
    }
    const PS = window.FinPayslip;
    if (!PS) return;

    container.innerHTML = `<div class="${CARD} text-xs text-zinc-400">Lade Gehaltsabrechnungen…</div>`;
    try {
      await Promise.all([loadPayslips(), loadBankInflows()]);
    } catch (e) {
      container.innerHTML = `<div class="${CARD} text-xs text-amber-400">Gehaltsabrechnungen konnten nicht geladen werden: ${esc(e.message || e)}</div>`;
      return;
    }

    if (tableMissing) {
      container.innerHTML = `
        <div class="${CARD} border-amber-500/30 space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-sm font-medium text-amber-300">Gehaltsabrechnungen (SAP PDF)</h3>
            <span class="text-[11px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">Migration nötig</span>
          </div>
          <p class="text-xs text-zinc-400">
            Für das Speichern von Gehaltsabrechnungen fehlt noch die Tabelle <code class="text-zinc-300">fin_payslips</code>.
            Führe <code class="text-zinc-300">supabase/payslips.sql</code> im Supabase SQL-Editor aus. Du kannst PDFs aber bereits oben testen und prüfen.
          </p>
        </div>`;
      return;
    }

    const rowsHtml = cachedPayslips.map((p, idx) => {
      const cons = PS.checkConsistency(p);
      const match = PS.matchPayslipToDocuments(p, cachedInflows);
      const prev = cachedPayslips[idx + 1] || null;
      const diff = prev ? PS.diffWithPrevious(p, prev) : null;
      const consBadge = cons.ok
        ? `<span class="text-emerald-400" title="Brutto − Abzüge = Auszahlung">✓ ${cons.effectiveTotalRate.toFixed(1).replace('.', ',')} % Abzüge</span>`
        : `<span class="text-amber-400" title="Rechnerische Differenz ${eur(cons.diff)}">⚠ Diff ${eur(cons.diff)}</span>`;

      const netDiffStr = p.net_statutory > 0
        ? (Math.abs(cons.netToPayoutDiff) < 0.01
          ? '<span class="text-zinc-500">0,00 €</span>'
          : `<span class="text-zinc-300">${cons.netToPayoutDiff >= 0 ? '+' : ''}${eur(cons.netToPayoutDiff)}</span>`)
        : '<span class="text-zinc-600">—</span>';

      return `
        <tr class="border-t border-zinc-800/80 hover:bg-zinc-900/60">
          <td class="py-2 pr-2 font-mono text-zinc-200 whitespace-nowrap">${esc(p.period)}</td>
          <td class="py-2 pr-2 text-zinc-300 max-w-[11rem] truncate">${esc(p.employer || '—')}</td>
          <td class="py-2 pr-2 text-right font-mono text-zinc-200 whitespace-nowrap">${eur(p.gross_total)}</td>
          <td class="py-2 pr-2 text-right font-mono text-zinc-400 whitespace-nowrap">${eur(cons.totalTaxes + cons.totalSv)}</td>
          <td class="py-2 pr-2 text-right font-mono text-zinc-300 whitespace-nowrap">${p.net_statutory > 0 ? eur(p.net_statutory) : '—'}</td>
          <td class="py-2 pr-2 text-right font-mono font-semibold text-emerald-400 whitespace-nowrap">${eur(p.net_payout)}</td>
          <td class="py-2 pr-2 text-right font-mono whitespace-nowrap">${netDiffStr}</td>
          <td class="py-2 pr-2 text-xs whitespace-nowrap">${consBadge}</td>
          <td class="py-2 pr-2 whitespace-nowrap">${renderMatchBadge(match, p)}</td>
          <td class="py-2 text-right whitespace-nowrap space-x-1">
            <button type="button" data-ps-edit="${esc(p.id)}" class="text-xs px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700">Prüfen</button>
            <button type="button" data-ps-del="${esc(p.id)}" class="text-xs px-2 py-1 rounded-lg bg-zinc-900 hover:bg-red-950/60 text-zinc-400 hover:text-red-300 border border-zinc-800">✕</button>
          </td>
        </tr>
        ${diff ? `<tr class="text-[11px] text-zinc-500 bg-zinc-950/30"><td colspan="10" class="pb-1.5 pl-2">Vormonat (${esc(diff.previousPeriod)}): ${esc(diff.summary)}</td></tr>` : ''}`;
    }).join('');

    const unlinkedPayslips = cachedPayslips.filter((p) => !p.matched_document_id && Number(p.net_payout) > 0);
    container.innerHTML = `
      <div class="${CARD} space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="font-medium text-zinc-100 text-sm">Gehaltsabrechnungen (SAP PDF)</h3>
            <p class="text-xs text-zinc-400">Brutto-Netto-Prüfung und Abgleich mit deinen Bankeingängen auf Konto 3000.</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            ${cachedPayslips.length ? `
              <button type="button" id="btn-ps-cleanup" class="text-xs px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-red-950/60 text-zinc-400 hover:text-red-300 border border-zinc-800 hover:border-red-500/40 transition">
                Daten löschen…
              </button>` : ''}
            ${unlinkedPayslips.length ? `
              <button type="button" id="btn-ps-sync-docs" class="text-xs px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700">
                Belege erstellen (${unlinkedPayslips.length})
              </button>` : ''}
            <button type="button" id="btn-ps-new-pdf" class="text-xs px-3 py-1.5 rounded-xl stash-brand-grad font-semibold transition hover:opacity-90">
              + SAP-PDF einlesen
            </button>
          </div>
        </div>
        ${cachedPayslips.length ? `
          <div class="overflow-x-auto">
            <table class="w-full text-xs">
              <thead>
                <tr class="text-left text-zinc-500 border-b border-zinc-800">
                  <th class="py-1.5 pr-2">Monat</th>
                  <th class="py-1.5 pr-2">Arbeitgeber</th>
                  <th class="py-1.5 pr-2 text-right">Brutto</th>
                  <th class="py-1.5 pr-2 text-right">Steuern+SV</th>
                  <th class="py-1.5 pr-2 text-right">Ges. Netto</th>
                  <th class="py-1.5 pr-2 text-right">Auszahlung</th>
                  <th class="py-1.5 pr-2 text-right">Diff</th>
                  <th class="py-1.5 pr-2">Check</th>
                  <th class="py-1.5 pr-2">Bankabgleich</th>
                  <th class="py-1.5 text-right">Aktion</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        ` : `<div class="text-xs text-zinc-500 py-2">Noch keine Gehaltsabrechnungen gespeichert. Ziehe oben ein SAP-PDF in die Dropzone oder klicke auf „+ SAP-PDF einlesen“.</div>`}
      </div>`;

    $('btn-ps-new-pdf')?.addEventListener('click', () => $('imp-file')?.click());
    $('btn-ps-cleanup')?.addEventListener('click', () => openCleanupModal(container));
    $('btn-ps-sync-docs')?.addEventListener('click', async () => {
      const btn = $('btn-ps-sync-docs');
      if (btn) { btn.disabled = true; btn.textContent = 'Erstelle Belege…'; }
      let okCount = 0;
      try {
        for (const p of unlinkedPayslips) {
          const docId = await ensureDocumentForPayslip(p);
          if (!docId) continue;
          const { error } = await callWithRetry(
            () => sb.from('fin_payslips').update({ matched_document_id: docId, updated_at: new Date().toISOString() }).eq('id', p.id),
            { label: 'Gehaltsbeleg verknüpfen' }
          );
          if (error) throw error;
          okCount += 1;
        }
        if (typeof refreshOpenBadge === 'function') refreshOpenBadge();
        toast(`${okCount} Gehaltsbeleg${okCount === 1 ? '' : 'e'} erstellt/verknüpft.`);
        await renderPayslipSection(container);
      } catch (err) {
        toast(`Belegerstellung fehlgeschlagen: ${err.message || err}`);
        if (btn) { btn.disabled = false; btn.textContent = `Belege erstellen (${unlinkedPayslips.length})`; }
      }
    });
    container.querySelectorAll('[data-ps-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = cachedPayslips.find((x) => x.id === btn.dataset.psEdit);
        if (p) openPayslipModal(p, '', container);
      });
    });
    container.querySelectorAll('[data-ps-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const p = cachedPayslips.find((x) => x.id === btn.dataset.psDel);
        if (!p) return;
        const ok = await confirmDialog({
          title: 'Gehaltsabrechnung löschen',
          message: `Abrechnung für ${p.period} (${eur(p.net_payout)}) wirklich löschen? Bankbuchungen bleiben unverändert.`,
          confirmLabel: 'Löschen',
          danger: true
        });
        if (!ok) return;
        await callWithRetry(() => sb.from('fin_payslips').delete().eq('id', p.id), { label: 'Gehaltsabrechnung löschen' });
        toast(`Abrechnung ${p.period} gelöscht.`);
        await renderPayslipSection(container);
      });
    });
  }

  async function ensureDocumentForPayslip(p) {
    if (!p) return null;
    if (p.matched_document_id) return p.matched_document_id;
    const PS = window.FinPayslip;
    if (PS && cachedInflows.length) {
      const match = PS.matchPayslipToDocuments(p, cachedInflows);
      if (match.matched && match.status !== 'unmatched' && match.status !== 'amount_mismatch') {
        return match.matched.id;
      }
    }
    const net = Math.round((Number(p.net_payout) || 0) * 100) / 100;
    if (net <= 0) return null;
    const docDate = p.pay_date || `${p.period}-28`;
    const desc = `Gehaltsabrechnung ${p.period}${p.employer ? ' · ' + p.employer : ''}`;
    const items = [
      { account_id: '1900', amount: net, description: `${desc} (Verrechnung)` },
      { account_id: '3000', amount: -net, description: desc }
    ];
    const { data: docId, error } = await callWithRetry(
      () => sb.rpc('fin_post_document', {
        p_doc_date: docDate,
        p_posting_date: docDate,
        p_merchant_id: null,
        p_total_amount: Math.abs(net),
        p_status: 'open',
        p_source: 'manual',
        p_raw_hash: null,
        p_ember_receipt_id: null,
        p_items: items
      }),
      { timeoutMs: 15000, retries: 1, label: 'Gehaltsbeleg buchen' }
    );
    if (error) throw error;
    return docId || null;
  }

  function openPayslipModal(initialData, rawSanitizedText, listContainer) {
    const PS = window.FinPayslip;
    const prevModal = document.getElementById('payslip-modal');
    if (prevModal) prevModal.remove();

    const aiConfigured = Boolean(getAiConfig().apiKey);
    const data = {
      id: initialData.id || null,
      period: initialData.period || new Date().toISOString().slice(0, 7),
      pay_date: initialData.pay_date || '',
      employer: initialData.employer || '',
      tax_class: initialData.tax_class || '',
      gross_base: Number(initialData.gross_base) || 0,
      gross_bonus: Number(initialData.gross_bonus) || 0,
      gross_benefit: Number(initialData.gross_benefit) || 0,
      gross_total: Number(initialData.gross_total) || 0,
      tax_income: Number(initialData.tax_income) || 0,
      tax_soli: Number(initialData.tax_soli) || 0,
      tax_church: Number(initialData.tax_church) || 0,
      sv_kv: Number(initialData.sv_kv) || 0,
      sv_rv: Number(initialData.sv_rv) || 0,
      sv_av: Number(initialData.sv_av) || 0,
      sv_pv: Number(initialData.sv_pv) || 0,
      other_deductions: Number(initialData.other_deductions) || 0,
      other_additions: Number(initialData.other_additions) || 0,
      net_statutory: Number(initialData.net_statutory) || 0,
      net_payout: Number(initialData.net_payout) || 0,
      matched_document_id: initialData.matched_document_id || null,
      line_items: initialData.line_items || [],
      notes: initialData.notes || ''
    };

    const numField = (key, label) => `
      <label class="text-xs text-zinc-400 block">
        <span>${esc(label)}</span>
        <input type="number" step="0.01" data-ps-field="${esc(key)}" value="${Number(data[key] || 0).toFixed(2)}" class="${INPUT} w-full mt-1 text-right font-mono text-sm text-zinc-100">
      </label>`;

    const modal = document.createElement('div');
    modal.id = 'payslip-modal';
    modal.className = 'fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex stash-modal-backdrop justify-center';
    modal.innerHTML = `
      <div class="bg-zinc-900 border border-zinc-800 stash-sheet w-full max-w-2xl overflow-y-auto overscroll-contain p-4 sm:p-5 text-zinc-100 shadow-2xl space-y-4" style="max-height:92vh;max-height:92dvh">
        <div class="flex items-start justify-between gap-3">
          <div>
            <h3 class="text-base font-semibold text-white">Gehaltsabrechnung prüfen (SAP)</h3>
            <p class="text-xs text-zinc-400">Werte kontrollieren, rechnerisches Netto prüfen und mit dem Bankeingang abgleichen.</p>
          </div>
          <button type="button" id="ps-close-x" class="text-zinc-400 hover:text-zinc-200 px-2 py-1 rounded-lg hover:bg-zinc-800">✕</button>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <label class="text-xs text-zinc-400 block">
            <span>Monat (YYYY-MM)</span>
            <input type="text" data-ps-text="period" value="${esc(data.period)}" placeholder="2026-11" class="${INPUT} w-full mt-1 font-mono text-sm text-zinc-100">
          </label>
          <label class="text-xs text-zinc-400 block">
            <span>Zahltag</span>
            <input type="date" data-ps-text="pay_date" value="${esc(data.pay_date || '')}" class="${INPUT} w-full mt-1 font-mono text-sm text-zinc-100">
          </label>
          <label class="text-xs text-zinc-400 block">
            <span>Arbeitgeber</span>
            <input type="text" data-ps-text="employer" value="${esc(data.employer)}" placeholder="Firma" class="${INPUT} w-full mt-1 text-sm text-zinc-100">
          </label>
          <label class="text-xs text-zinc-400 block">
            <span>Steuerklasse</span>
            <input type="text" data-ps-text="tax_class" value="${esc(data.tax_class)}" placeholder="1" class="${INPUT} w-full mt-1 font-mono text-sm text-zinc-100">
          </label>
        </div>

        <div class="grid sm:grid-cols-3 gap-3 pt-1">
          <div class="bg-zinc-950/60 border border-zinc-800 rounded-xl p-3 space-y-2">
            <div class="text-xs font-semibold text-emerald-400 uppercase tracking-wider">Brutto</div>
            ${numField('gross_total', 'Gesamt-Brutto (€)')}
            ${numField('gross_base', 'Grundgehalt (€)')}
            ${numField('gross_bonus', 'Bonus / Sonderzahlung (€)')}
            ${numField('gross_benefit', 'Geldwerter Vorteil (€)')}
          </div>
          <div class="bg-zinc-950/60 border border-zinc-800 rounded-xl p-3 space-y-2">
            <div class="text-xs font-semibold text-amber-400 uppercase tracking-wider">Steuern &amp; SV</div>
            ${numField('tax_income', 'Lohnsteuer (€)')}
            ${numField('tax_soli', 'Solidaritätszuschlag (€)')}
            ${numField('tax_church', 'Kirchensteuer (€)')}
            ${numField('sv_kv', 'Krankenversicherung (€)')}
            ${numField('sv_rv', 'Rentenversicherung (€)')}
            ${numField('sv_av', 'Arbeitslosenvers. (€)')}
            ${numField('sv_pv', 'Pflegeversicherung (€)')}
          </div>
          <div class="bg-zinc-950/60 border border-zinc-800 rounded-xl p-3 space-y-2">
            <div class="text-xs font-semibold text-zinc-300 uppercase tracking-wider">Netto &amp; Auszahlung</div>
            ${numField('other_deductions', 'Sonst. Abzüge (bAV/Sachbezug)')}
            ${numField('other_additions', 'Zuschüsse / Erstattungen')}
            ${numField('net_statutory', 'Gesetzliches Netto (€)')}
            ${numField('net_payout', 'Auszahlungsbetrag (€)')}
          </div>
        </div>

        <!-- Live-Checks -->
        <div id="ps-live-checks" class="bg-zinc-950 border border-zinc-800 rounded-xl p-3 space-y-2 text-xs"></div>

        <details id="ps-line-items-wrap" class="text-xs text-zinc-400">
          <summary id="ps-line-items-summary" class="cursor-pointer hover:text-zinc-200">Erkannte Einzelzeilen (${(data.line_items || []).length})</summary>
          <div id="ps-line-items-list" class="mt-2 max-h-48 overflow-y-auto rounded-lg bg-zinc-950 border border-zinc-800 divide-y divide-zinc-800/70"></div>
        </details>

        ${rawSanitizedText ? `
          <details class="text-xs text-zinc-400">
            <summary class="cursor-pointer hover:text-zinc-200">Extrahierten PDF-Text anzeigen (anonymisiert)</summary>
            <pre class="mt-2 max-h-40 overflow-y-auto p-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] font-mono text-zinc-400 whitespace-pre-wrap">${esc(rawSanitizedText)}</pre>
          </details>
        ` : ''}

        <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800">
          <div class="flex gap-2">
            ${rawSanitizedText && aiConfigured ? `<button type="button" id="ps-ai-btn" class="text-xs px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-emerald-300 border border-emerald-500/30">Mit KI nachlesen</button>` : ''}
          </div>
          <div class="flex gap-2">
            <button type="button" id="ps-cancel" class="px-4 py-2 text-sm rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Abbrechen</button>
            <button type="button" id="ps-save" class="px-4 py-2 text-sm font-semibold rounded-xl stash-brand-grad transition hover:opacity-90 disabled:opacity-40">
              ${tableMissing ? 'Schließen (Tabelle fehlt)' : 'Speichern'}
            </button>
          </div>
        </div>
      </div>`;

    document.body.appendChild(modal);

    const readForm = () => {
      modal.querySelectorAll('[data-ps-text]').forEach((inp) => {
        data[inp.dataset.psText] = inp.value.trim();
      });
      modal.querySelectorAll('[data-ps-field]').forEach((inp) => {
        data[inp.dataset.psField] = numVal(inp.value);
      });
    };

    const updateChecks = () => {
      readForm();
      const cons = PS.checkConsistency(data);
      const match = PS.matchPayslipToDocuments(data, cachedInflows);
      if (match.matched && (match.status === 'matched_3000' || match.status === 'matched_4990')) {
        data.matched_document_id = match.matched.id;
      }
      const idx = cachedPayslips.findIndex((x) => x.period < data.period);
      const prev = idx >= 0 ? cachedPayslips[idx] : null;
      const diff = prev ? PS.diffWithPrevious(data, prev) : null;

      const checksEl = modal.querySelector('#ps-live-checks');
      checksEl.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span class="text-zinc-400">Rechnerisches Netto:</span>
            <b class="font-mono text-zinc-100 ml-1">${eur(cons.expectedNet)}</b>
            <span class="ml-2 ${cons.ok ? 'text-emerald-400' : 'text-amber-400'}">
              ${cons.ok ? '✓ Stimmt mit Auszahlung überein' : `⚠ Abweichung zur Auszahlung: ${eur(cons.diff)}`}
            </span>
          </div>
          <div class="text-zinc-400">
            Abgabenquote: <b class="text-zinc-200">${cons.effectiveTotalRate.toFixed(1).replace('.', ',')} %</b>
            <span class="text-zinc-500">(Steuern ${cons.effectiveTaxRate.toFixed(1).replace('.', ',')} % · SV ${cons.effectiveSvRate.toFixed(1).replace('.', ',')} %)</span>
          </div>
        </div>
        ${data.net_statutory > 0 ? (() => {
          const postItems = (Array.isArray(data.line_items) ? data.line_items : [])
            .filter((it) => it.category === 'other_deductions' || it.category === 'other_additions');
          const stepsHtml = postItems.length
            ? postItems.map((it) => `
              <div class="flex justify-between gap-2 text-[11px] text-zinc-400 pl-2">
                <span class="truncate">${esc(it.label || '')}</span>
                <span class="font-mono shrink-0 ${Number(it.amount) < 0 ? 'text-zinc-300' : 'text-emerald-300'}">${Number(it.amount) >= 0 ? '+' : ''}${eur(it.amount)}</span>
              </div>`).join('')
            : [
                data.other_deductions > 0 ? `<div class="flex justify-between gap-2 text-[11px] text-zinc-400 pl-2"><span>Sonstige Abzüge</span><span class="font-mono text-zinc-300">−${eur(data.other_deductions)}</span></div>` : '',
                data.other_additions > 0 ? `<div class="flex justify-between gap-2 text-[11px] text-zinc-400 pl-2"><span>Zuschüsse / Erstattungen</span><span class="font-mono text-emerald-300">+${eur(data.other_additions)}</span></div>` : ''
              ].join('');
          return `
          <div class="pt-1.5 border-t border-zinc-800/80 space-y-1">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-zinc-400">Weg vom Netto zur Auszahlung:</span>
              <span class="font-mono text-zinc-300">${eur(data.net_statutory)} → <b class="text-emerald-400">${eur(data.net_payout)}</b> <span class="text-zinc-500">(${cons.netToPayoutDiff >= 0 ? '+' : ''}${eur(cons.netToPayoutDiff)})</span></span>
            </div>
            ${stepsHtml}
          </div>`;
        })() : ''}
        <div class="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-zinc-800/80">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-zinc-400">Bankeingang:</span>
            ${renderMatchBadge(match)}
            ${match.matched ? `<span class="text-zinc-400 font-mono">${esc(match.matched.posting_date)} · ${eur(match.matched.amount)} · ${esc(match.matched.text.slice(0, 45))}</span>` : ''}
          </div>
          ${match.status === 'matched_4990' ? `<button type="button" id="ps-book-3000" class="text-xs px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40">Auf Konto 3000 buchen</button>` : ''}
        </div>
        ${diff ? `<div class="text-zinc-400 pt-1.5 border-t border-zinc-800/80">Vormonat (${esc(diff.previousPeriod)}): <span class="text-zinc-200">${esc(diff.summary)}</span></div>` : ''}
      `;

      modal.querySelector('#ps-book-3000')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Buche…';
        try {
          const doc = match.matched;
          await ledger.reclassifyOrSplitDocument(
            doc.id,
            doc.account_id,
            doc.amount,
            [{ accountId: '3000', amount: -doc.amount, memo: `Gehalt ${data.period}` }],
            { description: doc.text || `Gehalt ${data.period}` }
          );
          toast('Bankeingang auf Konto 3000 (Gehalt) umgebucht.');
          await loadBankInflows();
          await refreshOpenBadge?.();
          updateChecks();
        } catch (err) {
          toast(`Umbuchung fehlgeschlagen: ${err.message || err}`);
          btn.disabled = false;
          btn.textContent = 'Auf Konto 3000 buchen';
        }
      });
    };

    const renderLineItems = () => {
      const sumEl = modal.querySelector('#ps-line-items-summary');
      const listEl = modal.querySelector('#ps-line-items-list');
      const items = Array.isArray(data.line_items) ? data.line_items : [];
      if (sumEl) sumEl.textContent = `Erkannte Einzelzeilen (${items.length})`;
      if (!listEl) return;
      listEl.innerHTML = items.length
        ? items.map((it) => `
          <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]">
            <span class="truncate text-zinc-300">${esc(it.label || '')}</span>
            <span class="flex items-center gap-2 shrink-0">
              <span class="px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-500 border border-zinc-800">${esc(it.category || '')}</span>
              <span class="font-mono ${Number(it.amount) < 0 ? 'text-amber-300' : 'text-emerald-300'}">${eur(it.amount)}</span>
            </span>
          </div>`).join('')
        : '<div class="px-2.5 py-2 text-[11px] text-zinc-500">Keine Einzelzeilen erkannt.</div>';
    };

    modal.querySelectorAll('input').forEach((inp) => inp.addEventListener('input', updateChecks));
    updateChecks();
    renderLineItems();

    const close = () => modal.remove();
    modal.querySelector('#ps-close-x').addEventListener('click', close);
    modal.querySelector('#ps-cancel').addEventListener('click', close);

    modal.querySelector('#ps-ai-btn')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Lese mit KI…';
      try {
        const aiData = await extractPayslipWithAi(rawSanitizedText);
        for (const [k, v] of Object.entries(aiData || {})) {
          if (k === 'line_items' && Array.isArray(v)) {
            data.line_items = v;
            continue;
          }
          const textInp = modal.querySelector(`[data-ps-text="${k}"]`);
          if (textInp && v != null && String(v).trim()) textInp.value = String(v).trim();
          const numInp = modal.querySelector(`[data-ps-field="${k}"]`);
          if (numInp && Number.isFinite(Number(v))) numInp.value = Number(v).toFixed(2);
        }
        updateChecks();
        renderLineItems();
        toast('Felder per KI aktualisiert – bitte kurz prüfen.');
      } catch (err) {
        toast(`KI-Extraktion fehlgeschlagen: ${err.message || err}`);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Mit KI nachlesen';
      }
    });

    modal.querySelector('#ps-save').addEventListener('click', async () => {
      if (tableMissing) { close(); return; }
      readForm();
      if (!/^\d{4}-\d{2}$/.test(data.period)) {
        toast('Bitte einen gültigen Monat im Format YYYY-MM eingeben.');
        return;
      }
      const btn = modal.querySelector('#ps-save');
      btn.disabled = true;
      btn.textContent = 'Speichere…';
      try {
        if (!data.matched_document_id && Number(data.net_payout) > 0) {
          try {
            const docId = await ensureDocumentForPayslip(data);
            if (docId) data.matched_document_id = docId;
          } catch (docErr) {
            toast(`Hinweis: Beleg konnte nicht gebucht werden (${docErr.message || docErr})`);
          }
        }
        const payload = {
          period: data.period,
          pay_date: data.pay_date || null,
          employer: data.employer || '',
          tax_class: data.tax_class || '',
          gross_base: data.gross_base,
          gross_bonus: data.gross_bonus,
          gross_benefit: data.gross_benefit,
          gross_total: data.gross_total,
          tax_income: data.tax_income,
          tax_soli: data.tax_soli,
          tax_church: data.tax_church,
          sv_kv: data.sv_kv,
          sv_rv: data.sv_rv,
          sv_av: data.sv_av,
          sv_pv: data.sv_pv,
          other_deductions: data.other_deductions,
          other_additions: data.other_additions,
          net_statutory: data.net_statutory,
          net_payout: data.net_payout,
          matched_document_id: data.matched_document_id || null,
          line_items: data.line_items || [],
          notes: data.notes || '',
          updated_at: new Date().toISOString()
        };
        if (data.id) {
          const { error } = await callWithRetry(
            () => sb.from('fin_payslips').update(payload).eq('id', data.id),
            { label: 'Gehaltsabrechnung aktualisieren' }
          );
          if (error) throw error;
        } else {
          const { error } = await callWithRetry(
            () => sb.from('fin_payslips').upsert(payload, { onConflict: 'user_id,period,employer' }),
            { label: 'Gehaltsabrechnung speichern' }
          );
          if (error) throw error;
        }
        if (typeof refreshOpenBadge === 'function') refreshOpenBadge();
        toast(`Gehaltsabrechnung ${data.period} gespeichert.`);
        close();
        await renderPayslipSection(listContainer);
      } catch (err) {
        toast(`Speichern fehlgeschlagen: ${err.message || err}`);
        btn.disabled = false;
        btn.textContent = 'Speichern';
      }
    });
  }

  async function loadDocsForCleanupPreview() {
    return fetchAll(() =>
      sb.from('fin_documents')
        .select('id, source, status, ember_receipt_id, fin_document_items(account_id, amount, description)')
        .neq('status', 'reversed')
        .order('id')
    );
  }

  async function executePayslipCleanup({ mode = 'all', reverseLinkedManual = false, preview = null } = {}) {
    const cleanMode = mode === 'imports_only' ? 'imports_only' : 'all';
    const doReverse = cleanMode === 'all' && Boolean(reverseLinkedManual);
    let result = null;

    // 1) Server-Delete zuerst (bevorzugt atomare RPC; sonst RLS-Fallback)
    const { data: rpcData, error: rpcErr } = await callWithRetry(
      () => sb.rpc('fin_delete_payslip_data', {
        p_mode: cleanMode,
        p_reverse_linked_manual: doReverse
      }),
      { timeoutMs: 20000, retries: 1, label: 'Gehaltsdaten löschen' }
    );

    if (!rpcErr && rpcData) {
      result = {
        mode: rpcData.mode || cleanMode,
        deleted_payslips: Number(rpcData.deleted_payslips) || 0,
        reversed_docs: Number(rpcData.reversed_docs) || 0
      };
    } else {
      const msg = String(rpcErr?.message || rpcErr || '');
      const rpcMissing = /fin_delete_payslip_data|42883|PGRST202|Could not find the function/i.test(msg);
      if (!rpcMissing) throw rpcErr;

      // RLS-Fallback ohne installierte Migration
      let reversedDocs = 0;
      const PS = window.FinPayslip;
      if (doReverse && PS) {
        const docsForRev = preview?.manualClearingIds
          ? preview
          : PS.classifyPayslipCleanupDocs(await loadDocsForCleanupPreview(), cachedPayslips);
        for (const docId of docsForRev.manualClearingIds || []) {
          const { error: revErr } = await callWithRetry(
            () => sb.rpc('fin_reverse_document', { p_doc_id: docId }),
            { timeoutMs: 15000, retries: 1, label: 'Gehalts-Verrechnungsbeleg stornieren' }
          );
          if (revErr) throw revErr;
          reversedDocs += 1;
        }
      }

      const ids = cachedPayslips.map((p) => p?.id).filter(Boolean);
      let deletedPayslips = 0;
      if (ids.length) {
        const { error: delErr } = await callWithRetry(
          () => sb.from('fin_payslips').delete().in('id', ids),
          { timeoutMs: 15000, retries: 1, label: 'Gehaltsabrechnungen löschen' }
        );
        if (delErr) throw delErr;
        deletedPayslips = ids.length;
      }

      result = {
        mode: cleanMode,
        deleted_payslips: deletedPayslips,
        reversed_docs: reversedDocs
      };
    }

    // 2) Client-Cleanup (In-Memory, offene Modals, ggf. defensive Browser-Keys)
    cachedPayslips = [];
    cachedInflows = [];
    const openModal = document.getElementById('payslip-modal');
    if (openModal) openModal.remove();
    try {
      window.FinPayslip?.purgePayslipBrowserStorage?.(window.localStorage, window.sessionStorage);
    } catch { /* ignore */ }

    if (typeof refreshOpenBadge === 'function') {
      try { await refreshOpenBadge(); } catch { /* ignore */ }
    }
    try {
      window.dispatchEvent(new CustomEvent('stash:payslips-deleted', { detail: result }));
    } catch { /* ignore */ }

    return result;
  }

  async function openCleanupModal(listContainer) {
    const PS = window.FinPayslip;
    if (!PS) return;
    const prevModal = document.getElementById('payslip-cleanup-modal');
    if (prevModal) prevModal.remove();

    let preview = {
      payslipCount: cachedPayslips.length,
      lineItemCount: cachedPayslips.reduce((s, p) => s + (Array.isArray(p?.line_items) ? p.line_items.length : 0), 0),
      manualClearingIds: [],
      protectedBank3000Count: 0
    };
    let previewWarning = '';
    try {
      const docs = await loadDocsForCleanupPreview();
      preview = PS.classifyPayslipCleanupDocs(docs, cachedPayslips);
    } catch (e) {
      previewWarning = `Hinweis: Beleg-Vorschau konnte nicht geladen werden (${e.message || e}).`;
    }

    const modal = document.createElement('div');
    modal.id = 'payslip-cleanup-modal';
    modal.className = 'fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex stash-modal-backdrop justify-center';
    modal.innerHTML = `
      <div class="bg-zinc-900 border border-zinc-800 stash-sheet w-full max-w-lg overflow-y-auto overscroll-contain p-4 sm:p-5 text-zinc-100 shadow-2xl space-y-4" style="max-height:92vh;max-height:92dvh">
        <div class="flex items-start justify-between gap-3">
          <div>
            <h3 class="text-base font-semibold text-white">Gehalts- &amp; Brutto-Netto-Daten löschen</h3>
            <p class="text-xs text-zinc-400">Zweistufige Sicherheitsabfrage – übrige Buchhaltung und <code class="text-zinc-300">ember</code> bleiben geschützt.</p>
          </div>
          <button type="button" id="ps-clean-close-x" class="text-zinc-400 hover:text-zinc-200 px-2 py-1 rounded-lg hover:bg-zinc-800">✕</button>
        </div>

        <div class="grid grid-cols-3 gap-2 text-center">
          <div class="bg-zinc-950 border border-zinc-800 rounded-xl p-2.5">
            <div class="text-lg font-mono font-semibold text-red-300">${preview.payslipCount}</div>
            <div class="text-[11px] text-zinc-400">Abrechnungen</div>
          </div>
          <div class="bg-zinc-950 border border-zinc-800 rounded-xl p-2.5">
            <div class="text-lg font-mono font-semibold text-amber-300">${preview.lineItemCount}</div>
            <div class="text-[11px] text-zinc-400">Einzelzeilen</div>
          </div>
          <div class="bg-zinc-950 border border-zinc-800 rounded-xl p-2.5">
            <div class="text-lg font-mono font-semibold text-sky-300">${preview.manualClearingIds.length}</div>
            <div class="text-[11px] text-zinc-400">Offene 1900/3000</div>
          </div>
        </div>

        ${previewWarning ? `<div class="text-xs text-amber-300 bg-amber-950/40 border border-amber-500/30 rounded-xl px-3 py-2">${esc(previewWarning)}</div>` : ''}

        <div class="text-xs bg-emerald-950/30 border border-emerald-500/30 text-emerald-200 rounded-xl px-3 py-2">
          Geschützt: <b>${preview.protectedBank3000Count}</b> normale Bankeingänge auf Konto <code class="text-emerald-100">3000</code>
          (<code class="text-emerald-100">bank_import</code>) sowie alle <code class="text-emerald-100">ember</code>-Belege &amp; der An/Aus-Toggle bleiben unverändert erhalten.
        </div>

        <div class="space-y-2 text-xs">
          <div class="font-medium text-zinc-300">Löschumfang wählen</div>
          <label class="flex items-start gap-2.5 p-2.5 rounded-xl bg-zinc-950 border border-zinc-800 hover:border-zinc-700 cursor-pointer">
            <input type="radio" name="ps-clean-mode" value="imports_only" class="mt-0.5 accent-emerald-500" checked>
            <span>
              <b class="text-zinc-100 block">Nur Gehaltsabrechnungen &amp; Import-Historie</b>
              <span class="text-zinc-400">Leert <code class="text-zinc-300">fin_payslips</code> inkl. Brutto/Netto-Details &amp; Einzelzeilen. Alle Buchungsbelege im Hauptbuch bleiben unverändert.</span>
            </span>
          </label>
          <label class="flex items-start gap-2.5 p-2.5 rounded-xl bg-zinc-950 border border-zinc-800 hover:border-red-500/40 cursor-pointer">
            <input type="radio" name="ps-clean-mode" value="all" class="mt-0.5 accent-red-500">
            <span>
              <b class="text-zinc-100 block">Alle Gehaltsdaten inkl. offener Gehalts-Verrechnungsbelege</b>
              <span class="text-zinc-400">Leert <code class="text-zinc-300">fin_payslips</code> und storniert zusätzlich die ${preview.manualClearingIds.length} explizit als Gehaltsabrechnung angelegten offenen manuellen <code class="text-zinc-300">1900/3000</code>-Belege (Soll/Haben bleibt konsistent).</span>
            </span>
          </label>
        </div>

        <label class="flex items-start gap-2.5 text-xs text-zinc-300 pt-1 cursor-pointer select-none">
          <input type="checkbox" id="ps-clean-confirm-chk" class="mt-0.5 accent-red-500">
          <span>Ich verstehe, dass die ausgewählten Gehalts- &amp; Brutto-Netto-Daten unwiderruflich entfernt werden.</span>
        </label>

        <div class="flex justify-end gap-2 pt-2 border-t border-zinc-800">
          <button type="button" id="ps-clean-cancel" class="px-4 py-2 text-sm rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Abbrechen</button>
          <button type="button" id="ps-clean-submit" disabled class="px-4 py-2 text-sm font-semibold rounded-xl bg-red-600 hover:bg-red-500 text-white transition disabled:opacity-40 disabled:cursor-not-allowed">
            Endgültig löschen
          </button>
        </div>
      </div>`;

    document.body.appendChild(modal);

    const close = () => modal.remove();
    const chk = modal.querySelector('#ps-clean-confirm-chk');
    const submitBtn = modal.querySelector('#ps-clean-submit');
    chk.addEventListener('change', () => {
      submitBtn.disabled = !chk.checked;
    });
    modal.querySelector('#ps-clean-close-x').addEventListener('click', close);
    modal.querySelector('#ps-clean-cancel').addEventListener('click', close);

    submitBtn.addEventListener('click', async () => {
      if (!chk.checked) return;
      const mode = modal.querySelector('input[name="ps-clean-mode"]:checked')?.value || 'imports_only';
      submitBtn.disabled = true;
      submitBtn.textContent = 'Lösche…';
      try {
        const res = await executePayslipCleanup({
          mode,
          reverseLinkedManual: mode === 'all',
          preview
        });
        const revHint = res.reversed_docs > 0 ? `, ${res.reversed_docs} Verrechnungsbeleg${res.reversed_docs === 1 ? '' : 'e'} storniert` : '';
        toast(`${res.deleted_payslips} Gehaltsabrechnung${res.deleted_payslips === 1 ? '' : 'en'} gelöscht${revHint}.`);
        close();
        await renderPayslipSection(listContainer);
      } catch (err) {
        toast(`Löschen fehlgeschlagen: ${err.message || err}`);
        submitBtn.disabled = !chk.checked;
        submitBtn.textContent = 'Endgültig löschen';
      }
    });
  }

  async function handlePdfFile(file, listContainer) {
    const PS = window.FinPayslip;
    if (!PS) {
      toast('Payslip-Parser nicht geladen.');
      return;
    }
    toast(`Lese PDF „${file.name}“…`);
    try {
      const [pdfjsLib, buf] = await Promise.all([loadPdfJs(), file.arrayBuffer()]);
      const rawText = await PS.extractPdfText(buf, pdfjsLib);
      const sanitized = PS.sanitizePayslipText(rawText);
      const parsed = PS.parseSapPayslip(sanitized);
      await Promise.all([loadPayslips().catch(() => []), loadBankInflows().catch(() => [])]);
      openPayslipModal(parsed, sanitized, listContainer);
    } catch (err) {
      toast(`PDF konnte nicht gelesen werden: ${err.message || err}`);
    }
  }

  return { renderPayslipSection, handlePdfFile, openCleanupModal, executePayslipCleanup };
}
