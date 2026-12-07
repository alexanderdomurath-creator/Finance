// assetsView.js – Sachwerte-Übersicht, Anlagen-Nebenbuch & Create/Edit-Modal (Tab „Sachwerte“)
import { confirmDialog } from './confirmDialog.js?v=20261207-234';
import { callWithRetry } from './ledger.js?v=20261207-234';

const FA = window.FinAssets;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const CARD = 'bg-zinc-900 border border-zinc-800 rounded-xl p-4';
const TILE = 'bg-zinc-950 border border-zinc-800 rounded-lg p-3';
const INPUT = 'bg-zinc-950 border border-zinc-800 rounded px-3 py-2 text-sm text-white w-full';
const BTN = 'stash-brand-grad font-semibold rounded-xl px-3 py-2 text-sm transition hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed';
const SEG_ON = 'stash-brand-grad font-semibold';
const SEG_OFF = 'text-zinc-400 hover:text-white';

const LIFE_OPTIONS = [3, 5, 10, 15];

export class AssetsController {
  constructor(supabase, toast, onChange = null) {
    this.sb = supabase;
    this.toast = toast || (() => {});
    this.onChange = onChange || (() => {});
    this.assets = [];
    this.recentExpenses = [];
    this.ledgerFixedItems = [];
    this.assetAccounts = new Map();
    this.useLocalFallback = false;
    this.sortByValue = false;
    this.modalAsset = null;
    this.modalOpen = false;
    this.depInfoOpen = false;
    document.addEventListener('click', (e) => {
      if (!this.depInfoOpen || !this.el) return;
      if (!e.target.closest('#asset-dep-info-wrap')) {
        this.depInfoOpen = false;
        this.el.querySelector('#asset-dep-info-popover')?.classList.add('hidden');
        this.el.querySelector('#asset-dep-info-btn')?.setAttribute('aria-expanded', 'false');
      }
    });
  }

  async init(containerEl) {
    this.el = containerEl;
    this.depInfoOpen = false;
    this.el.innerHTML = `<div class="${CARD} text-sm text-zinc-400">Lade Sachwerte…</div>`;
    await this.load();
    this.render();
  }

  async load() {
    const { data, error } = await this.sb.from('fin_assets').select('*').order('purchase_date', { ascending: false });
    if (error) {
      // Tabelle fehlt noch (Migration supabase/real-assets.sql nicht ausgeführt): lokaler Fallback ohne Crash
      this.useLocalFallback = true;
      this.assets = FA.readAssetsFromStorage();
    } else {
      this.useLocalFallback = false;
      this.assets = (data || []).map(FA.normalizeAsset).filter(Boolean);
      FA.writeAssetsToStorage(this.assets);
    }

    // Letzte Ausgaben-Belege für Schritt 3 („Transaktion verknüpfen“) laden
    const { data: docs } = await this.sb
      .from('fin_documents')
      .select('id, posting_date, total_amount, fin_merchants ( name ), fin_document_items ( account_id, amount )')
      .neq('status', 'reversed')
      .lt('total_amount', 0)
      .order('posting_date', { ascending: false })
      .limit(40);
    this.recentExpenses = docs || [];

    // Hauptbuch-Abstimmkonten (15xx) & Abschreibungskonto (4800) für Nebenbuch-Abgleich laden
    const [{ data: fixedItems }, { data: accRows }] = await Promise.all([
      this.sb
        .from('fin_document_items')
        .select('account_id, amount, fin_documents!inner(status)')
        .like('account_id', '15%')
        .neq('fin_documents.status', 'reversed'),
      this.sb
        .from('fin_accounts')
        .select('id, name, account_class')
        .or('id.like.15%,id.eq.4800')
    ]);
    this.ledgerFixedItems = fixedItems || [];
    this.assetAccounts = new Map((accRows || []).map(a => [String(a.id), a]));

    this.onChange(this.assets);
  }

  txLabel(txId) {
    if (!txId) return '';
    const d = this.recentExpenses.find(x => x.id === txId);
    if (!d) return `Transaktion ${String(txId).slice(0, 8)}…`;
    const m = d.fin_merchants?.name || 'Ausgabe';
    const counter = (d.fin_document_items || []).find(it => Number(it.amount) > 0);
    const accTag = counter?.account_id ? ` · Kto ${counter.account_id}` : '';
    return `${d.posting_date} · ${m} (${eur(Math.abs(Number(d.total_amount) || 0))}${accTag})`;
  }

  render() {
    const summary = FA.summarizeAssets(this.assets);
    const groups = new Map();
    for (const a of this.assets) {
      const cat = FA.ASSET_CATEGORIES[a.category] ? a.category : 'OTHER';
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat).push(a);
    }

    this.el.innerHTML = `
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-base font-medium text-zinc-100">Sachwerte &amp; Inventar</h2>
            <p class="text-xs text-zinc-500">Materielle Vermögensgegenstände mit automatischer Abschreibung</p>
          </div>
          <div class="flex items-center gap-2">
            ${this.assets.length > 1 ? `
            <div class="flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-xs">
              <button data-asset-sort="cat" class="px-2.5 py-1 rounded ${!this.sortByValue ? SEG_ON : SEG_OFF}">Nach Kategorie</button>
              <button data-asset-sort="val" class="px-2.5 py-1 rounded ${this.sortByValue ? SEG_ON : SEG_OFF}">Nach Wert</button>
            </div>` : ''}
            <button id="asset-add-btn" class="${BTN}">+ Sachwert hinzufügen</button>
          </div>
        </div>

        ${this.useLocalFallback ? `
        <div class="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          Hinweis: Tabelle <code class="font-mono">fin_assets</code> ist in Supabase noch nicht angelegt – Daten werden lokal im Browser gespeichert. Migration: <code class="font-mono">supabase/real-assets.sql</code>.
        </div>` : ''}

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div class="${TILE}">
            <div class="text-[11px] uppercase tracking-wider text-zinc-500">Gesamtwert Sachwerte</div>
            <div class="text-lg font-mono font-semibold text-emerald-400 mt-0.5">${eur(summary.currentTotal)}</div>
            <div class="text-[11px] text-zinc-500">${summary.count} Gegenst${summary.count === 1 ? 'and' : 'ände'}</div>
          </div>
          <div class="${TILE}">
            <div class="text-[11px] uppercase tracking-wider text-zinc-500">Ursprünglicher Kaufwert</div>
            <div class="text-lg font-mono font-semibold text-zinc-100 mt-0.5">${eur(summary.purchaseTotal)}</div>
            <div class="text-[11px] text-zinc-500">Anschaffungskosten</div>
          </div>
          <div class="${TILE}">
            <div class="text-[11px] uppercase tracking-wider text-zinc-500">Gesamter Wertverlust</div>
            <div class="text-lg font-mono font-semibold ${summary.depreciationTotal > 0 ? 'text-amber-400' : 'text-zinc-100'} mt-0.5">
              ${summary.depreciationTotal > 0 ? '−' : ''}${eur(Math.abs(summary.depreciationTotal))}
            </div>
            <div class="text-[11px] text-zinc-500">${summary.depreciationPct.toLocaleString('de-DE', { maximumFractionDigits: 1 })} % vom Kaufwert</div>
          </div>
        </div>

        ${this.renderReconciliation(FA.reconcileSubledger(this.assets, this.ledgerFixedItems))}

        ${!this.assets.length ? `
          <div class="${CARD} text-center py-10 space-y-3">
            <div class="text-3xl">🎹</div>
            <div class="text-sm text-zinc-300 font-medium">Noch keine Sachwerte erfasst</div>
            <p class="text-xs text-zinc-500 max-w-md mx-auto">Erfasse größere Anschaffungen wie Klavier, Einbauküche oder E-Bike, um deinen realen Vermögenswert inkl. Abschreibung zu verfolgen.</p>
            <button id="asset-empty-add" class="${BTN}">+ Ersten Sachwert anlegen</button>
          </div>
        ` : this.sortByValue ? `
          <section class="${CARD} grid sm:grid-cols-2 gap-3">
            ${[...this.assets].sort((a, b) => FA.calculateAssetValue(b) - FA.calculateAssetValue(a)).map(a => this.renderCard(a, FA.ASSET_CATEGORIES[a.category] || FA.ASSET_CATEGORIES.OTHER)).join('')}
          </section>
        ` : [...groups.entries()].map(([catKey, items]) => this.renderGroup(catKey, items)).join('')}
      </div>
      ${this.modalOpen ? this.renderModal() : ''}
    `;

    this.el.querySelector('#asset-add-btn')?.addEventListener('click', () => this.openModal(null));
    this.el.querySelector('#asset-empty-add')?.addEventListener('click', () => this.openModal(null));
    const depInfoBtn = this.el.querySelector('#asset-dep-info-btn');
    const depInfoPop = this.el.querySelector('#asset-dep-info-popover');
    depInfoBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.depInfoOpen = !this.depInfoOpen;
      depInfoPop?.classList.toggle('hidden', !this.depInfoOpen);
      depInfoBtn.setAttribute('aria-expanded', this.depInfoOpen ? 'true' : 'false');
    });
    this.el.querySelector('#asset-dep-info-close')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.depInfoOpen = false;
      depInfoPop?.classList.add('hidden');
      depInfoBtn?.setAttribute('aria-expanded', 'false');
    });
    this.el.querySelector('#asset-book-dep')?.addEventListener('click', () => {
      this.depInfoOpen = false;
      depInfoPop?.classList.add('hidden');
      depInfoBtn?.setAttribute('aria-expanded', 'false');
      this.bookDepreciation();
    });
    this.el.querySelectorAll('[data-asset-sort]').forEach(b => {
      b.onclick = () => { this.sortByValue = b.dataset.assetSort === 'val'; this.render(); };
    });
    this.el.querySelectorAll('[data-asset-edit]').forEach(b => {
      b.onclick = () => this.openModal(this.assets.find(a => a.id === b.dataset.assetEdit) || null);
    });
    this.el.querySelectorAll('[data-asset-del]').forEach(b => {
      b.onclick = () => this.deleteAsset(b.dataset.assetDel);
    });
    if (this.modalOpen) this.bindModalEvents();
  }

  renderReconciliation(recon) {
    if (Math.abs(recon.ledgerTotal) < 0.005 && Math.abs(recon.subledgerTotal) < 0.005) return '';
    const badge = recon.status === 'balanced'
      ? '<span class="px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">Abgestimmt ✓</span>'
      : recon.status === 'depreciation_due'
        ? '<span class="px-2 py-0.5 rounded-full text-[11px] bg-amber-500/15 border border-amber-500/30 text-amber-300">Abschreibung offen</span>'
        : '<span class="px-2 py-0.5 rounded-full text-[11px] bg-sky-500/15 border border-sky-500/30 text-sky-300">Hauptbuch &lt; Nebenbuch</span>';

    return `
      <div class="${CARD} flex flex-wrap items-center justify-between gap-3">
        <div class="space-y-1">
          <div class="flex items-center gap-2">
            <span class="text-xs font-medium uppercase tracking-wider text-zinc-400">Abstimmkonto Hauptbuch (1500) ↔ Nebenbuch</span>
            ${badge}
          </div>
          <div class="text-xs text-zinc-400 flex flex-wrap gap-x-4 gap-y-1">
            <span>Hauptbuch <span class="font-mono text-zinc-200">${eur(recon.ledgerTotal)}</span></span>
            <span>Nebenbuch <span class="font-mono text-emerald-400">${eur(recon.subledgerTotal)}</span></span>
            <span>Differenz <span class="font-mono ${Math.abs(recon.diff) < 0.01 ? 'text-emerald-400' : 'text-amber-300'}">${recon.diff > 0 ? '+' : ''}${eur(recon.diff)}</span></span>
          </div>
          ${recon.status === 'underbooked' ? '<p class="text-[11px] text-zinc-500">Hinweis: Im Nebenbuch steht mehr Wert als auf 15xx im Hauptbuch. Prüfe im Journal, ob die Anschaffung auf 1510–1590 gebucht ist.</p>' : ''}
        </div>
        ${recon.status === 'depreciation_due' ? `
          <div id="asset-dep-info-wrap" class="relative flex items-center gap-1.5">
            <button id="asset-book-dep" class="px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-600 hover:bg-amber-500 text-white">
              Abschreibung buchen (${eur(recon.diff)})
            </button>
            <button type="button" id="asset-dep-info-btn" aria-label="Info zur Abschreibung" aria-expanded="${this.depInfoOpen ? 'true' : 'false'}" title="Was passiert beim Buchen?" class="w-7 h-7 rounded-lg border border-zinc-700 bg-zinc-950 hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 flex items-center justify-center shrink-0 transition-colors">
              <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10"/>
                <line x1="12" y1="16" x2="12" y2="12"/>
                <line x1="12" y1="8" x2="12.01" y2="8"/>
              </svg>
            </button>
            <div id="asset-dep-info-popover" role="dialog" aria-label="Erläuterung Abschreibung buchen" class="${this.depInfoOpen ? '' : 'hidden '}absolute right-0 top-full mt-2 w-80 max-w-[calc(100vw-2rem)] z-40 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl p-3.5 text-xs text-zinc-300 space-y-2">
              <div class="flex items-center justify-between gap-2">
                <span class="font-medium text-zinc-100">Was passiert beim Buchen?</span>
                <button type="button" id="asset-dep-info-close" aria-label="Schließen" class="text-zinc-400 hover:text-white leading-none px-1">✕</button>
              </div>
              <p class="text-zinc-400 leading-relaxed">
                Gleicht den Buchwert deiner Sachanlagen im Hauptbuch (<span class="font-mono text-zinc-200">15xx</span>) an den aktuellen Zeitwert im Nebenbuch an.
              </p>
              <ul class="space-y-1 text-zinc-400 list-disc pl-4 leading-relaxed">
                <li><span class="text-zinc-200">Buchungssatz:</span> Soll <span class="font-mono text-zinc-200">4800</span> (Abschreibungen) an Haben <span class="font-mono text-zinc-200">15xx</span> über <span class="font-mono text-amber-300">${eur(recon.diff)}</span>.</li>
                <li><span class="text-zinc-200">Wirkung:</span> Der Wertverlust erscheint als Aufwand in GuV &amp; Übersicht; der Bilanzwert sinkt auf den Nebenbuch-Stand.</li>
                <li><span class="text-zinc-200">Bestätigung:</span> Vor dem Buchen öffnet sich ein Dialog mit Datum und exakten Konten.</li>
              </ul>
            </div>
          </div>
        ` : ''}
      </div>`;
  }

  async bookDepreciation() {
    const recon = FA.reconcileSubledger(this.assets, this.ledgerFixedItems);
    if (recon.diff < 0.01) return this.toast('Keine offene Abschreibung vorhanden.');
    if (!this.assetAccounts.has('4800')) {
      return this.toast('Konto 4800 (Abschreibungen) fehlt – bitte zuerst im Tab „Konten“ auf „Standardkonten anlegen“ klicken.');
    }

    // Haben-Zeilen auf die 15xx-Konten mit positivem Überschuss verteilen (Summe exakt = recon.diff)
    let remaining = recon.diff;
    const credits = [];
    const positives = recon.byAccount.filter(r => r.diff > 0.005);
    for (let i = 0; i < positives.length && remaining > 0.005; i++) {
      const r = positives[i];
      const take = i === positives.length - 1
        ? Math.round(remaining * 100) / 100
        : Math.round(Math.min(r.diff, remaining) * 100) / 100;
      if (take > 0) {
        credits.push({ account_id: r.accountId, amount: -take, description: `Abschreibung Sachanlagen (${r.accountId})` });
        remaining = Math.round((remaining - take) * 100) / 100;
      }
    }
    if (remaining > 0.005) {
      const fallback = recon.byAccount.find(r => r.ledgerBalance > 0)?.accountId || '1590';
      credits.push({ account_id: fallback, amount: -remaining, description: `Abschreibung Sachanlagen (${fallback})` });
    }

    const totalDep = Math.round(credits.reduce((s, c) => s + Math.abs(c.amount), 0) * 100) / 100;
    const today = new Date().toISOString().slice(0, 10);
    const creditSummary = credits.map(c => `${c.account_id} (${eur(Math.abs(c.amount))})`).join(', ');
    const ok = await confirmDialog({
      title: 'Abschreibung ins Hauptbuch buchen?',
      message: `Am ${today} wird eine Abschreibung über ${eur(totalDep)} gebucht: Soll 4800 (Abschreibungen) an Haben ${creditSummary}.`,
      confirmLabel: 'Abschreibung buchen'
    });
    if (!ok) return;

    const items = [
      { account_id: '4800', amount: totalDep, description: 'Planmäßige Abschreibung Sachanlagen (Nebenbuch)' },
      ...credits
    ];

    try {
      const { error } = await callWithRetry(
        () => this.sb.rpc('fin_post_document', {
          p_doc_date: today,
          p_posting_date: today,
          p_merchant_id: null,
          p_total_amount: totalDep,
          p_status: 'cleared',
          p_source: 'manual',
          p_raw_hash: null,
          p_ember_receipt_id: null,
          p_items: items
        }),
        { timeoutMs: 20000, retries: 0, label: 'Abschreibung buchen' }
      );
      if (error) throw error;
      this.toast(`Abschreibung über ${eur(totalDep)} gebucht.`);
      await this.load();
      this.render();
    } catch (e) {
      this.toast('Abschreibung fehlgeschlagen: ' + (e.message || e));
    }
  }

  renderGroup(catKey, items) {
    const cat = FA.ASSET_CATEGORIES[catKey] || FA.ASSET_CATEGORIES.OTHER;
    const groupSum = items.reduce((s, a) => s + FA.calculateAssetValue(a), 0);
    return `
      <section class="${CARD} space-y-3">
        <div class="flex items-center justify-between border-b border-zinc-800 pb-2">
          <div class="flex items-center gap-2 text-sm font-medium text-zinc-100">
            <span>${cat.icon}</span>
            <span>${esc(cat.label)}</span>
            <span class="text-xs text-zinc-500">(${items.length})</span>
          </div>
          <span class="font-mono text-sm text-emerald-400">${eur(groupSum)}</span>
        </div>
        <div class="grid sm:grid-cols-2 gap-3">
          ${items.map(a => this.renderCard(a, cat)).join('')}
        </div>
      </section>`;
  }

  renderCard(a, cat) {
    const cur = FA.calculateAssetValue(a);
    const price = Number(a.purchase_price) || 0;
    const ratio = price > 0 ? Math.max(0, Math.min(100, (cur / price) * 100)) : 100;
    const daysLeft = FA.warrantyDaysRemaining(a);
    const showWarranty = daysLeft != null && daysLeft >= 0 && daysLeft < 60;
    const modelInfo = a.valuation_model === 'MANUAL_CONSTANT'
      ? 'Wert stabil / manuell'
      : `${a.valuation_model === 'DEGRESSIVE_DEPRECIATION' ? 'Degressiv' : 'Linear'} · ${a.useful_life_years || '—'} J.`;

    return `
      <div class="bg-zinc-950 border border-zinc-800 rounded-xl p-3.5 space-y-2.5 flex flex-col justify-between">
        <div class="space-y-2">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 font-medium text-sm text-zinc-100 truncate">
                <span>${cat.icon}</span>
                <span class="truncate">${esc(a.name)}</span>
              </div>
              <div class="text-[11px] text-zinc-500 mt-0.5">${esc(a.purchase_date)} · ${esc(modelInfo)}</div>
            </div>
            <div class="text-right shrink-0">
              <div class="font-mono text-sm font-semibold text-emerald-400">${eur(cur)}</div>
              <div class="font-mono text-[11px] text-zinc-500">Kauf: ${eur(price)}</div>
            </div>
          </div>

          <div class="h-1.5 bg-zinc-900 rounded-full overflow-hidden">
            <div class="h-full bg-emerald-500 rounded-full" style="width:${ratio.toFixed(1)}%"></div>
          </div>

          <div class="flex flex-wrap gap-1.5 text-[11px]">
            ${showWarranty ? `<span class="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300">Restgarantie: ${daysLeft} Tage</span>` : ''}
            ${a.linked_transaction_id ? `<span class="px-2 py-0.5 rounded-full bg-zinc-900 border border-zinc-700 text-zinc-300">Bereits über ${esc(this.txLabel(a.linked_transaction_id))} erfasst</span>` : ''}
            ${a.serial_number ? `<span class="px-2 py-0.5 rounded-full bg-zinc-900 border border-zinc-800 text-zinc-400 font-mono">SN: ${esc(a.serial_number)}</span>` : ''}
          </div>
        </div>

        <div class="flex justify-end gap-2 pt-1 border-t border-zinc-900 text-xs">
          <button data-asset-edit="${esc(a.id)}" class="px-2 py-1 rounded border border-zinc-800 text-zinc-300 hover:bg-zinc-900">Bearbeiten</button>
          <button data-asset-del="${esc(a.id)}" class="px-2 py-1 rounded border border-zinc-800 text-red-400 hover:bg-red-950/40">Löschen</button>
        </div>
      </div>`;
  }

  openModal(asset) {
    const today = new Date().toISOString().slice(0, 10);
    this.modalAsset = asset ? { ...asset } : {
      id: null,
      name: '',
      category: 'HOME_KITCHEN',
      purchase_date: today,
      purchase_price: '',
      valuation_model: 'LINEAR_DEPRECIATION',
      useful_life_years: 10,
      residual_value: 0,
      manual_current_value: null,
      linked_transaction_id: null,
      warranty_end_date: '',
      serial_number: '',
      notes: '',
      attachments: []
    };
    this.modalOpen = true;
    this.render();
  }

  closeModal() {
    this.modalOpen = false;
    this.modalAsset = null;
    this.render();
  }

  renderModal() {
    const a = this.modalAsset;
    const isAuto = a.valuation_model !== 'MANUAL_CONSTANT';
    const catOpts = Object.values(FA.ASSET_CATEGORIES)
      .map(c => `<option value="${c.id}" ${a.category === c.id ? 'selected' : ''}>${c.icon} ${esc(c.label)} (Kto ${FA.defaultAccountForCategory(c.id)})</option>`).join('');
    const lifeVal = Number(a.useful_life_years) || 10;
    const txOpts = `<option value="">— Keine Verknüpfung —</option>` + this.recentExpenses
      .map(d => `<option value="${esc(d.id)}" ${a.linked_transaction_id === d.id ? 'selected' : ''}>${esc(this.txLabel(d.id))}</option>`).join('');

    return `
      <div id="asset-modal" class="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3">
        <div class="bg-zinc-900 border border-zinc-800 rounded-xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 text-zinc-100 shadow-2xl space-y-4">
          <div class="flex items-center justify-between">
            <h3 class="font-medium text-base">${a.id ? 'Sachwert bearbeiten' : 'Neuer Sachwert'}</h3>
            <button id="asset-modal-close" class="text-zinc-400 hover:text-white text-lg leading-none">✕</button>
          </div>

          <form id="asset-form" class="space-y-4">
            <!-- Schritt 1: Basisdaten -->
            <div class="space-y-2.5 bg-zinc-950/60 border border-zinc-800 rounded-lg p-3">
              <div class="text-xs font-medium uppercase tracking-wider text-emerald-400">1. Basisdaten</div>
              <div>
                <label class="block text-xs text-zinc-400 mb-1">Bezeichnung *</label>
                <input id="af-name" required value="${esc(a.name)}" placeholder="z. B. Steinway Klavier, Einbauküche" class="${INPUT}">
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label class="block text-xs text-zinc-400 mb-1">Kategorie</label>
                  <select id="af-cat" class="${INPUT}">${catOpts}</select>
                </div>
                <div>
                  <label class="block text-xs text-zinc-400 mb-1">Kaufpreis (€) *</label>
                  <input id="af-price" type="number" step="0.01" min="0" required value="${esc(a.purchase_price)}" class="${INPUT}">
                </div>
                <div>
                  <label class="block text-xs text-zinc-400 mb-1">Kaufdatum *</label>
                  <input id="af-date" type="date" required value="${esc(a.purchase_date)}" class="${INPUT}">
                </div>
              </div>
            </div>

            <!-- Schritt 2: Bewertungslogik -->
            <div class="space-y-2.5 bg-zinc-950/60 border border-zinc-800 rounded-lg p-3">
              <div class="text-xs font-medium uppercase tracking-wider text-emerald-400">2. Bewertungslogik</div>
              <div class="flex bg-zinc-950 p-1 rounded-lg border border-zinc-800 text-xs">
                <button type="button" data-val-mode="AUTO" class="flex-1 py-1.5 rounded ${isAuto ? SEG_ON : SEG_OFF}">Automatisch abschreiben (Küche, Elektronik)</button>
                <button type="button" data-val-mode="MANUAL_CONSTANT" class="flex-1 py-1.5 rounded ${!isAuto ? SEG_ON : SEG_OFF}">Wert stabil halten (Klavier, Schmuck)</button>
              </div>
              <div id="af-auto-fields" class="${isAuto ? '' : 'hidden'} grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label class="block text-xs text-zinc-400 mb-1">Methode</label>
                  <select id="af-model" class="${INPUT}">
                    <option value="LINEAR_DEPRECIATION" ${a.valuation_model === 'LINEAR_DEPRECIATION' ? 'selected' : ''}>Linear</option>
                    <option value="DEGRESSIVE_DEPRECIATION" ${a.valuation_model === 'DEGRESSIVE_DEPRECIATION' ? 'selected' : ''}>Degressiv</option>
                  </select>
                </div>
                <div>
                  <label class="block text-xs text-zinc-400 mb-1">Nutzungsdauer (Jahre)</label>
                  <input id="af-life" type="number" min="1" step="1" value="${esc(lifeVal)}" class="${INPUT}">
                </div>
                <div>
                  <label class="block text-xs text-zinc-400 mb-1">Restwert (€)</label>
                  <input id="af-residual" type="number" step="0.01" min="0" value="${esc(a.residual_value ?? 0)}" class="${INPUT}">
                </div>
              </div>
              <div id="af-manual-fields" class="${!isAuto ? '' : 'hidden'}">
                <label class="block text-xs text-zinc-400 mb-1">Aktueller Schätzwert (€, leer = Kaufpreis)</label>
                <input id="af-manual" type="number" step="0.01" min="0" value="${a.manual_current_value != null ? esc(a.manual_current_value) : ''}" placeholder="Optional" class="${INPUT}">
              </div>
              <div class="text-xs text-zinc-400 flex justify-between pt-1">
                <span>Berechneter Zeitwert heute:</span>
                <span id="af-preview" class="font-mono text-emerald-400 font-medium">${eur(FA.calculateAssetValue(a))}</span>
              </div>
            </div>

            <!-- Schritt 3: Optional / Details -->
            <details class="bg-zinc-950/60 border border-zinc-800 rounded-lg p-3 text-sm">
              <summary class="cursor-pointer text-xs font-medium uppercase tracking-wider text-zinc-300">3. Details, Garantie &amp; Transaktion (optional)</summary>
              <div class="space-y-2.5 mt-3">
                <div>
                  <label class="block text-xs text-zinc-400 mb-1">Ausgaben-Transaktion verknüpfen (Anti-Double-Counting)</label>
                  <select id="af-tx" class="${INPUT}">${txOpts}</select>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label class="block text-xs text-zinc-400 mb-1">Garantieende</label>
                    <input id="af-warranty" type="date" value="${esc(a.warranty_end_date || '')}" class="${INPUT}">
                  </div>
                  <div>
                    <label class="block text-xs text-zinc-400 mb-1">Seriennummer</label>
                    <input id="af-serial" value="${esc(a.serial_number || '')}" placeholder="Optional" class="${INPUT}">
                  </div>
                </div>
                <div>
                  <label class="block text-xs text-zinc-400 mb-1">Notizen / Beleg-Referenz</label>
                  <textarea id="af-notes" rows="2" class="${INPUT}" placeholder="z. B. Rechnung vom Fachhändler">${esc(a.notes || '')}</textarea>
                </div>
              </div>
            </details>

            <div class="flex justify-end gap-2 pt-2">
              <button type="button" id="asset-cancel" class="px-3 py-2 rounded border border-zinc-700 hover:bg-zinc-800 text-sm">Abbrechen</button>
              <button type="submit" class="${BTN}">Speichern</button>
            </div>
          </form>
        </div>
      </div>`;
  }

  readFormPayload() {
    const isManual = this.modalAsset.valuation_model === 'MANUAL_CONSTANT';
    const price = Math.max(0, parseFloat(this.el.querySelector('#af-price').value) || 0);
    const manualRaw = this.el.querySelector('#af-manual').value;
    return {
      name: this.el.querySelector('#af-name').value.trim(),
      category: this.el.querySelector('#af-cat').value,
      purchase_price: price,
      purchase_date: this.el.querySelector('#af-date').value,
      valuation_model: isManual ? 'MANUAL_CONSTANT' : this.el.querySelector('#af-model').value,
      useful_life_years: isManual ? null : Number(this.el.querySelector('#af-life').value),
      residual_value: isManual ? 0 : Math.max(0, parseFloat(this.el.querySelector('#af-residual').value) || 0),
      manual_current_value: isManual && manualRaw !== '' ? Math.max(0, parseFloat(manualRaw) || 0) : null,
      linked_transaction_id: this.el.querySelector('#af-tx').value || null,
      warranty_end_date: this.el.querySelector('#af-warranty').value || null,
      serial_number: this.el.querySelector('#af-serial').value.trim() || null,
      notes: this.el.querySelector('#af-notes').value.trim() || null,
      attachments: this.modalAsset.attachments || []
    };
  }

  bindModalEvents() {
    const updatePreview = () => {
      const p = this.readFormPayload();
      const el = this.el.querySelector('#af-preview');
      if (el) el.textContent = eur(FA.calculateAssetValue(p));
    };

    this.el.querySelector('#asset-modal-close').onclick = () => this.closeModal();
    this.el.querySelector('#asset-cancel').onclick = () => this.closeModal();
    this.el.querySelectorAll('[data-val-mode]').forEach(b => {
      b.onclick = () => {
        const manual = b.dataset.valMode === 'MANUAL_CONSTANT';
        this.modalAsset.valuation_model = manual ? 'MANUAL_CONSTANT' : (this.el.querySelector('#af-model')?.value || 'LINEAR_DEPRECIATION');
        this.el.querySelector('#af-auto-fields').classList.toggle('hidden', manual);
        this.el.querySelector('#af-manual-fields').classList.toggle('hidden', !manual);
        this.el.querySelectorAll('[data-val-mode]').forEach(btn => {
          const on = btn === b;
          btn.className = `flex-1 py-1.5 rounded ${on ? SEG_ON : SEG_OFF}`;
        });
        updatePreview();
      };
    });
    ['#af-price', '#af-date', '#af-model', '#af-life', '#af-residual', '#af-manual'].forEach(sel => {
      this.el.querySelector(sel)?.addEventListener('input', updatePreview);
      this.el.querySelector(sel)?.addEventListener('change', updatePreview);
    });

    this.el.querySelector('#asset-form').onsubmit = async (e) => {
      e.preventDefault();
      const payload = this.readFormPayload();
      if (!payload.name || !payload.purchase_date) return;

      if (this.useLocalFallback) {
        if (this.modalAsset.id) {
          this.assets = this.assets.map(a => a.id === this.modalAsset.id ? { ...a, ...payload } : a);
        } else {
          this.assets = [{ id: crypto.randomUUID(), ...payload }, ...this.assets];
        }
        FA.writeAssetsToStorage(this.assets);
        this.toast('Sachwert lokal gespeichert.');
        this.modalOpen = false;
        this.modalAsset = null;
        this.onChange(this.assets);
        this.render();
        return;
      }

      const op = this.modalAsset.id
        ? this.sb.from('fin_assets').update(payload).eq('id', this.modalAsset.id)
        : this.sb.from('fin_assets').insert(payload);
      const { error } = await op;
      if (error) return this.toast('Speichern fehlgeschlagen: ' + error.message);
      this.toast('Sachwert gespeichert.');
      this.modalOpen = false;
      this.modalAsset = null;
      await this.load();
      this.render();
    };
  }

  async deleteAsset(id) {
    const a = this.assets.find(x => x.id === id);
    if (!a) return;
    const ok = await confirmDialog({
      title: 'Sachwert löschen?',
      message: `„${a.name}“ wird dauerhaft aus deinem Inventar entfernt.`,
      confirmLabel: 'Löschen',
      danger: true
    });
    if (!ok) return;

    if (this.useLocalFallback) {
      this.assets = this.assets.filter(x => x.id !== id);
      FA.writeAssetsToStorage(this.assets);
      this.toast('Sachwert gelöscht.');
      this.onChange(this.assets);
      this.render();
      return;
    }

    const { error } = await this.sb.from('fin_assets').delete().eq('id', id);
    if (error) return this.toast('Löschen fehlgeschlagen: ' + error.message);
    this.toast('Sachwert gelöscht.');
    await this.load();
    this.render();
  }
}
