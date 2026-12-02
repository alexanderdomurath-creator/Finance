// journalView.js – Buchungsjournal & Split-Editor für Stash
export class JournalController {
  constructor(supabase, ledgerService) {
    this.sb = supabase;
    this.ledger = ledgerService;
    this.accounts = [];
    this.documents = [];
    this.activeDoc = null;
    this.filterMode = 'active'; // 'active' | 'unassigned' | 'all'
    this.bindModalEvents();
  }

  async init(containerEl) {
    this.container = containerEl;
    await this.loadAccounts();
    await this.refresh();
  }

  async loadAccounts() {
    const { data, error } = await this.sb
      .from('fin_accounts')
      .select('id, name, account_class, parent_id')
      .eq('is_active', true)
      .order('id');
    if (error) throw error;
    this.accounts = data || [];
  }

  async refresh() {
    let query = this.sb
      .from('fin_documents')
      .select(`
        id, doc_date, posting_date, total_amount, status, source, ember_receipt_id,
        fin_merchants ( id, name, default_account_id ),
        fin_document_items ( id, line_no, account_id, amount, description )
      `)
      .order('posting_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(300);

    if (this.filterMode !== 'all') {
      query = query.neq('status', 'reversed');
    }

    const { data, error } = await query;
    if (error) throw error;

    let docs = data || [];
    if (this.filterMode === 'unassigned') {
      docs = docs.filter(d => d.fin_document_items.some(i => i.account_id === '4990'));
    }

    this.documents = docs;
    this.renderList();
  }

  getAccountName(id) {
    const acc = this.accounts.find(a => a.id === id);
    return acc ? `${acc.id} ${acc.name}` : id;
  }

  renderList() {
    const unassignedCount = this.documents.filter(d =>
      d.status !== 'reversed' && d.fin_document_items.some(i => i.account_id === '4990')
    ).length;

    this.container.innerHTML = `
      <div class="bg-zinc-900/90 border border-zinc-800 rounded-xl p-5">
        <div class="flex flex-wrap justify-between items-center gap-3 mb-4">
          <div class="flex items-center gap-2">
            <span class="text-sm text-zinc-300 font-medium">Letzte ${this.documents.length} Belege</span>
            <div class="flex bg-zinc-950 p-1 rounded-lg border border-zinc-800 text-xs">
              <button data-filter="active" class="filter-btn px-2.5 py-1 rounded ${this.filterMode === 'active' ? 'bg-emerald-600 text-white' : 'text-zinc-400 hover:text-white'}">Aktiv</button>
              <button data-filter="unassigned" class="filter-btn px-2.5 py-1 rounded ${this.filterMode === 'unassigned' ? 'bg-amber-600 text-white' : 'text-zinc-400 hover:text-white'}">
                Klärung 4990 (${unassignedCount})
              </button>
              <button data-filter="all" class="filter-btn px-2.5 py-1 rounded ${this.filterMode === 'all' ? 'bg-zinc-700 text-white' : 'text-zinc-400 hover:text-white'}">Inkl. Stornos</button>
            </div>
          </div>
          <button id="btn-reconcile-transfers" class="bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium px-4 py-2 rounded-lg transition">
            Umbuchungen abgleichen
          </button>
        </div>

        <div class="divide-y divide-zinc-800/80">
          ${this.documents.map(doc => this.renderRow(doc)).join('')}
        </div>
      </div>
    `;

    this.container.querySelectorAll('.filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.filterMode = btn.dataset.filter;
        this.refresh();
      });
    });

    this.container.querySelectorAll('.doc-row').forEach(row => {
      row.addEventListener('click', () => {
        const doc = this.documents.find(d => d.id === row.dataset.docId);
        if (doc && doc.status !== 'reversed') this.openModal(doc);
      });
    });
  }

  renderRow(doc) {
    // Bank-/Bestandskonto (1010, 1020, 1110, 1200) vs. Gegenkonten trennen
    const bankItem = doc.fin_document_items.find(i => ['1010', '1020', '1110', '1200'].includes(i.account_id))
      || doc.fin_document_items[0];
    const counterItems = doc.fin_document_items.filter(i => i.id !== bankItem.id);

    const isReversed = doc.status === 'reversed';
    const isUnassigned = counterItems.some(i => i.account_id === '4990');
    const displayAmount = bankItem.amount;
    const amountColor = isReversed
      ? 'text-zinc-500 line-through'
      : displayAmount >= 0 ? 'text-emerald-400' : 'text-zinc-100';

    const categoryBadges = counterItems.map(ci => {
      const badgeStyle = ci.account_id === '4990'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : 'bg-zinc-800 text-zinc-300 border-zinc-700';
      return `<span class="inline-flex items-center px-2 py-0.5 rounded text-xs border ${badgeStyle}">
        ${this.getAccountName(ci.account_id)}${counterItems.length > 1 ? ` (${Math.abs(ci.amount).toFixed(2)} €)` : ''}
      </span>`;
    }).join(' ');

    return `
      <div data-doc-id="${doc.id}" class="doc-row py-3 px-2 flex items-center justify-between gap-4 hover:bg-zinc-800/40 rounded-lg cursor-pointer transition ${isReversed ? 'opacity-50' : ''}">
        <div class="flex items-center gap-4 min-w-0">
          <span class="text-xs font-mono text-zinc-400 shrink-0">${doc.posting_date}</span>
          <span class="text-xs text-zinc-400 w-24 truncate shrink-0">${this.getAccountName(bankItem.account_id).replace(/^\d+\s/, '')}</span>
          <div class="min-w-0">
            <div class="text-sm font-medium text-white truncate">
              ${doc.fin_merchants?.name || bankItem.description || 'Buchung'}
              ${isReversed ? '<span class="ml-2 text-[10px] uppercase bg-red-950 text-red-400 px-1.5 py-0.5 rounded">Storniert</span>' : ''}
            </div>
            <div class="text-xs text-zinc-400 truncate">${bankItem.description || ''}</div>
          </div>
        </div>

        <div class="flex items-center gap-3 shrink-0">
          <div class="hidden sm:flex flex-wrap gap-1 justify-end">${categoryBadges}</div>
          <span class="font-mono text-sm font-semibold w-24 text-right ${amountColor}">
            ${displayAmount >= 0 ? '+' : ''}${displayAmount.toFixed(2).replace('.', ',')} €
          </span>
        </div>
      </div>
    `;
  }

  // --- Modal & Split-Editor Logik ---

  openModal(doc) {
    this.activeDoc = doc;
    const bankItem = doc.fin_document_items.find(i => ['1010', '1020', '1110', '1200'].includes(i.account_id))
      || doc.fin_document_items[0];
    const counterItems = doc.fin_document_items.filter(i => i.id !== bankItem.id);

    this.activeBankItem = bankItem;

    document.getElementById('modal-merchant').textContent = doc.fin_merchants?.name || 'Beleg aufteilen / kategorisieren';
    document.getElementById('modal-meta').textContent = `${doc.posting_date} · ${this.getAccountName(bankItem.account_id)} · Quelle: ${doc.source}`;
    document.getElementById('modal-total').textContent = `${bankItem.amount >= 0 ? '+' : ''}${bankItem.amount.toFixed(2).replace('.', ',')} €`;
    document.getElementById('chk-save-merchant-rule').checked = false;

    const rowsEl = document.getElementById('split-rows');
    rowsEl.innerHTML = '';

    counterItems.forEach(item => {
      // Gegenpositionen haben das umgekehrte Vorzeichen zur Bankbewegung
      // Im UI zeigen wir den Betrag positiv (als absoluten Teilbetrag) für intuitive Eingabe
      this.appendSplitRow(item.account_id, Math.abs(item.amount), item.description || '');
    });

    this.recalcSplitBalance();
    document.getElementById('doc-modal').classList.remove('hidden');
  }

  appendSplitRow(selectedAccountId = '4100', absAmount = 0, note = '') {
    const rowsEl = document.getElementById('split-rows');
    const row = document.createElement('div');
    row.className = 'split-row grid grid-cols-12 gap-2 items-center bg-zinc-950 p-2 rounded-lg border border-zinc-800';

    const optionsHtml = this.accounts
      .filter(a => !['1000', '1100', '2000', '2100'].includes(a.id)) // Keine reinen Sammelkonten
      .map(a => `<option value="${a.id}" ${a.id === selectedAccountId ? 'selected' : ''}>${a.id} – ${a.name}</option>`)
      .join('');

    row.innerHTML = `
      <select class="split-account col-span-5 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs text-white">
        ${optionsHtml}
      </select>
      <input type="text" placeholder="Notiz (optional)" value="${note}" class="split-note col-span-4 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs text-zinc-200">
      <input type="number" step="0.01" min="0.01" value="${absAmount ? absAmount.toFixed(2) : ''}" placeholder="0.00" class="split-amount col-span-2 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs font-mono text-right text-white">
      <button type="button" class="btn-remove-row col-span-1 text-zinc-500 hover:text-red-400 text-center text-sm">✕</button>
    `;

    row.querySelector('.split-amount').addEventListener('input', () => this.recalcSplitBalance());
    row.querySelector('.btn-remove-row').addEventListener('click', () => {
      if (rowsEl.children.length > 1) {
        row.remove();
        this.recalcSplitBalance();
      }
    });

    rowsEl.appendChild(row);
  }

  recalcSplitBalance() {
    const targetAbs = Math.abs(this.activeBankItem.amount);
    const inputs = [...document.querySelectorAll('.split-amount')];
    const sum = inputs.reduce((acc, inp) => acc + (parseFloat(inp.value) || 0), 0);
    const diff = Number((targetAbs - sum).toFixed(2));

    const indicator = document.getElementById('split-balance-indicator');
    const saveBtn = document.getElementById('btn-save-splits');

    if (diff === 0 && sum > 0) {
      indicator.textContent = 'Ausgeglichen (0,00 € Rest)';
      indicator.className = 'font-mono text-xs font-semibold text-emerald-400';
      saveBtn.disabled = false;
    } else {
      indicator.textContent = `Differenz: ${diff.toFixed(2).replace('.', ',')} €`;
      indicator.className = 'font-mono text-xs font-semibold text-amber-400';
      saveBtn.disabled = true;
    }
  }

  bindModalEvents() {
    document.getElementById('btn-close-modal')?.addEventListener('click', () => {
      document.getElementById('doc-modal').classList.add('hidden');
    });

    document.getElementById('btn-add-split')?.addEventListener('click', () => {
      // Restbetrag automatisch in die neue Zeile eintragen
      const targetAbs = Math.abs(this.activeBankItem.amount);
      const currentSum = [...document.querySelectorAll('.split-amount')]
        .reduce((acc, inp) => acc + (parseFloat(inp.value) || 0), 0);
      const rest = Math.max(0, Number((targetAbs - currentSum).toFixed(2)));
      this.appendSplitRow('4200', rest, '');
      this.recalcSplitBalance();
    });

    document.getElementById('btn-reverse-only')?.addEventListener('click', async () => {
      if (!confirm('Diesen Beleg wirklich stornieren?')) return;
      await this.sb.rpc('fin_reverse_document', { p_doc_id: this.activeDoc.id });
      document.getElementById('doc-modal').classList.add('hidden');
      await this.refresh();
    });

    document.getElementById('btn-save-splits')?.addEventListener('click', async () => {
      // Vorzeichen der Gegenpositionen muss entgegengesetzt zur Bankbewegung sein:
      // Bankabbuchung (-50) -> Gegenpositionen positiv (+30, +20)
      // Bankeingang (+100) -> Gegenpositionen negativ (-100)
      const sign = this.activeBankItem.amount < 0 ? 1 : -1;

      const splits = [...document.querySelectorAll('.split-row')].map(row => ({
        account_id: row.querySelector('.split-account').value,
        amount: sign * Math.abs(parseFloat(row.querySelector('.split-amount').value)),
        description: row.querySelector('.split-note').value.trim()
      }));

      // Optional Händler-Standardkonto speichern (wenn nicht gesplittet)
      if (document.getElementById('chk-save-merchant-rule').checked && this.activeDoc.fin_merchants?.id && splits.length === 1) {
        await this.sb
          .from('fin_merchants')
          .update({ default_account_id: splits[0].account_id })
          .eq('id', this.activeDoc.fin_merchants.id);
      }

      await this.ledger.reclassifyOrSplitDocument(
        this.activeDoc.id,
        this.activeBankItem.account_id,
        this.activeBankItem.amount,
        splits
      );

      document.getElementById('doc-modal').classList.add('hidden');
      await this.refresh();
    });
  }
}