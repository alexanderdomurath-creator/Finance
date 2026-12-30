// closingWizard.js – Modularer Monats- & Jahresabschluss-Wizard für Stash
import { LedgerService } from './ledger.js?v=20261230-026';
import { stepOpenDocs } from './closingSteps/stepOpenDocs.js?v=20261230-026';
import { stepClear4990 } from './closingSteps/stepClear4990.js?v=20261230-026';
import { stepInventory1400 } from './closingSteps/stepInventory1400.js?v=20261230-026';
import { stepAfa } from './closingSteps/stepAfa.js?v=20261230-026';
import { stepPeriodChecks } from './closingSteps/stepPeriodChecks.js?v=20261230-026';
import { stepAccruals } from './closingSteps/stepAccruals.js?v=20261230-026';
import { stepYearEndCarryforward } from './closingSteps/stepYearEndCarryforward.js?v=20261230-026';
import { stepFinalize } from './closingSteps/stepFinalize.js?v=20261230-026';

export const MONTHLY_STEPS = [
  stepOpenDocs,
  stepClear4990,
  stepInventory1400,
  stepAfa,
  stepPeriodChecks,
  stepFinalize
];

export const ANNUAL_STEPS = [
  stepOpenDocs,
  stepClear4990,
  stepInventory1400,
  stepAfa,
  stepPeriodChecks,
  stepAccruals,
  stepYearEndCarryforward,
  stepFinalize
];

export const CLOSING_STEPS = MONTHLY_STEPS;

export class ClosingWizardController {
  constructor(supabase, { toast, esc, eur }) {
    this.sb = supabase;
    this.ledger = new LedgerService(supabase);
    this.toast = toast;
    this.esc = esc;
    this.eur = eur;

    this.period = getDefaultClosingPeriod();
    this.mode = 'monthly'; // 'monthly' | 'annual'
    this.activeStepIndex = 0;
    this.accounts = [];
    this.costObjects = [];
    this.history = [];
    this.preview = null;
    this.afa = null;
    this.annual = null;
    this.checklist = {};
    this.container = null;
  }

  getActiveSteps() {
    return this.mode === 'annual' ? ANNUAL_STEPS : MONTHLY_STEPS;
  }

  getYear() {
    return String(this.period || '').slice(0, 4);
  }

  async init(containerEl) {
    this.container = containerEl;
    this.container.innerHTML = `<div class="bg-zinc-900 border border-zinc-800 rounded-xl p-4 text-sm text-zinc-400">Lade Abschluss-Wizard…</div>`;
    try {
      await Promise.all([this.loadMasterData(), this.loadPeriodData()]);
      this.render();
    } catch (err) {
      this.container.innerHTML = `<div class="bg-zinc-900 border border-red-900/50 rounded-xl p-4 text-sm text-amber-400">Wizard konnte nicht geladen werden: ${this.esc(err.message || err)}</div>`;
    }
  }

  async loadMasterData() {
    const [accRes, costRes, histRes] = await Promise.all([
      this.sb.from('fin_accounts').select('id, name, account_class, parent_id, is_active').eq('is_active', true).order('id'),
      this.sb.from('fin_cost_objects').select('id, code, name, type, status').neq('status', 'closed').order('type').order('code'),
      this.sb.from('period_closings').select('period, status, is_locked, snapshot, closed_at').order('period', { ascending: false }).limit(12)
    ]);
    if (accRes.error) throw accRes.error;
    if (costRes.error) throw costRes.error;
    if (histRes.error) throw histRes.error;

    const rawAccs = accRes.data || [];
    window.FinPrivacy?.setAccounts?.(rawAccs);
    this.accounts = window.FinPrivacy?.filterAccounts ? window.FinPrivacy.filterAccounts(rawAccs) : rawAccs;
    this.costObjects = costRes.data || [];
    this.history = histRes.data || [];
  }

  async loadAnnualDocs(year, withDocType = true) {
    const out = [];
    const pageSize = 1000;
    const docTypeCol = withDocType ? ', doc_type' : '';
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await this.sb
        .from('fin_documents')
        .select(`id, posting_date, total_amount, status, source${docTypeCol}, raw_hash, notes, reversed_by_doc_id, fin_merchants(name), fin_document_items(id, account_id, amount, description)`)
        .lte('posting_date', `${year}-12-31`)
        .neq('status', 'reversed')
        .is('reversed_by_doc_id', null)
        .order('posting_date', { ascending: true })
        .order('id', { ascending: true })
        .range(from, from + pageSize - 1);
      if (error && withDocType && /doc_type/.test(String(error.message || ''))) {
        return this.loadAnnualDocs(year, false);
      }
      if (error) throw error;
      const rows = data || [];
      out.push(...rows);
      if (rows.length < pageSize) return out;
    }
  }

  async loadAnnualData() {
    const year = this.getYear();
    const svHash = `sv:${year}`;
    const fc = globalThis.FinClosing;

    const [docs, svRes, fpRes] = await Promise.all([
      this.loadAnnualDocs(year),
      this.sb
        .from('fin_documents')
        .select('id, posting_date, total_amount, status, raw_hash')
        .eq('raw_hash', svHash)
        .neq('status', 'reversed')
        .maybeSingle(),
      this.sb
        .from('fiscal_periods')
        .select('period, year, status, closed_at, closing_belnr')
        .eq('year', Number(year))
    ]);

    const fiscalTableAvailable = !(fpRes.error && (fpRes.error.code === '42P01' || fpRes.error.code === 'PGRST205' || /fiscal_periods/i.test(String(fpRes.error.message || ''))));
    const fiscalRows = fiscalTableAvailable ? (fpRes.data || []) : [];
    const yearLocked = fiscalRows.some(r => r.period === year && r.status === 'closed');

    const carryforwardAccount = fc ? fc.resolveCarryforwardAccount(this.accounts) : null;
    const pnl = fc ? fc.computeAnnualPnL(docs, this.accounts, year) : { incomeTotal: 0, expenseTotal: 0, netResult: 0, incomeRows: [], expenseRows: [] };
    const arap = fc ? fc.computeOpenArapItems(docs, year) : { year, totalBalance: 0, items: [] };

    let svPreview = null;
    if (fc && carryforwardAccount) {
      try {
        svPreview = fc.buildSaldovortragDocument({
          docs,
          accounts: this.accounts,
          year,
          carryforwardAccountId: carryforwardAccount.id
        });
      } catch {
        svPreview = null;
      }
    }

    this.annual = {
      year,
      pnl,
      arap,
      svPreview,
      carryforwardAccount,
      existingSvDoc: svRes.error ? null : (svRes.data || null),
      fiscalTableAvailable,
      fiscalRows,
      yearLocked
    };
  }

  async loadPeriodData() {
    const rawHash = `afa:${this.period}`;
    const [prevRes, assetsRes, existingRes] = await Promise.all([
      this.sb.rpc('fin_period_preview', { p_period: this.period }),
      this.sb.from('fin_assets').select('*').order('purchase_date'),
      this.sb
        .from('fin_documents')
        .select('id, posting_date, total_amount, status, raw_hash')
        .eq('raw_hash', rawHash)
        .neq('status', 'reversed')
        .maybeSingle()
    ]);

    if (prevRes.error) throw prevRes.error;
    this.preview = prevRes.data;
    this.checklist = structuredClone(prevRes.data?.closing?.checklist_state || {});

    const calc = globalThis.FinAssets?.calculateMonthlyAfaForPeriod
      ? globalThis.FinAssets.calculateMonthlyAfaForPeriod(assetsRes.error ? [] : (assetsRes.data || []), this.period)
      : { period: this.period, monthEnd: null, rows: [], total: 0 };

    this.afa = {
      ...calc,
      existingDoc: existingRes.error ? null : (existingRes.data || null)
    };

    if (this.mode === 'annual') {
      await this.loadAnnualData();
    } else {
      this.annual = null;
    }
  }

  async refresh() {
    await Promise.all([this.loadMasterData(), this.loadPeriodData()]);
    this.render();
  }

  updateChecklist(stepId, patch) {
    this.checklist[stepId] = { ...(this.checklist[stepId] || {}), ...patch };
    this.renderStepperHeader();
  }

  getContext() {
    return {
      sb: this.sb,
      ledger: this.ledger,
      mode: this.mode,
      year: this.getYear(),
      period: this.period,
      accounts: this.accounts,
      costObjects: this.costObjects,
      history: this.history,
      preview: this.preview,
      afa: this.afa,
      annual: this.annual,
      checklist: this.checklist,
      toast: this.toast,
      esc: this.esc,
      eur: this.eur,
      refresh: () => this.refresh(),
      updateChecklist: (stepId, patch) => this.updateChecklist(stepId, patch)
    };
  }

  render() {
    const ctx = this.getContext();
    const steps = this.getActiveSteps();
    if (this.activeStepIndex >= steps.length) this.activeStepIndex = steps.length - 1;

    const closing = this.preview?.closing;
    const isLocked = closing?.status === 'closed' && closing?.is_locked;
    const yearLocked = Boolean(this.annual?.yearLocked);
    const isDecember = String(this.period || '').endsWith('-12');
    const step = steps[this.activeStepIndex] || steps[0];

    this.container.innerHTML = `
      <div class="space-y-4">
        <!-- Kopfbereich: Modus-Toggle, Periodenwahl & Status -->
        <div class="bg-zinc-900 border border-zinc-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-base font-semibold text-white">
              ${this.mode === 'annual' ? `Jahresabschluss-Wizard (GJ ${this.esc(this.getYear())})` : 'Monatsabschluss-Wizard'}
            </h2>
            <p class="text-xs text-zinc-400">
              Geführter ${this.mode === 'annual' ? 'Jahresabschluss inkl. ARAP, Saldovortrag (SV) & Periodensperre' : 'Periodenabschluss'} in ${steps.length} Schritten
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <!-- Modus-Toggle -->
            <div class="inline-flex rounded-lg bg-zinc-950 border border-zinc-800 p-0.5 text-xs">
              <button type="button" id="btn-mode-monthly" class="px-3 py-1.5 rounded-md font-medium transition ${this.mode === 'monthly' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'}">
                Monatsabschluss
              </button>
              <button type="button" id="btn-mode-annual" class="px-3 py-1.5 rounded-md font-medium transition ${this.mode === 'annual' ? 'bg-indigo-600 text-white' : 'text-zinc-400 hover:text-zinc-200'}">
                Jahresabschluss
              </button>
            </div>
            <div class="flex items-center gap-2">
              <label class="text-xs text-zinc-400" for="closing-period-input">Periode</label>
              <input id="closing-period-input" type="month" value="${this.esc(this.period)}" class="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-sm text-white font-mono">
              <button type="button" id="btn-closing-refresh" class="bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-zinc-200">Aktualisieren</button>
            </div>
          </div>
        </div>

        ${this.mode === 'monthly' && isDecember ? `
          <div class="bg-indigo-950/35 border border-indigo-700/50 rounded-xl px-4 py-2.5 text-xs text-indigo-200 flex flex-wrap items-center justify-between gap-2">
            <span>Dezember erkannt (${this.esc(this.period)}) – möchtest du direkt den vollständigen Jahresabschluss inkl. ARAP, Saldovortrag (SV) und Periodensperre durchführen?</span>
            <button type="button" id="btn-quick-annual" class="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium transition">
              Zum Jahresabschluss ${this.esc(this.getYear())} wechseln →
            </button>
          </div>
        ` : ''}

        ${yearLocked ? `
          <div class="bg-indigo-950/40 border border-indigo-700/60 rounded-xl px-4 py-3 text-xs text-indigo-200 flex items-center justify-between gap-2">
            <span>🔒 Geschäftsjahr <b>${this.esc(this.getYear())}</b> ist final abgeschlossen und gesperrt. Für Nachbuchungen bitte im letzten Schritt wieder öffnen.</span>
          </div>
        ` : (isLocked ? `
          <div class="bg-amber-950/40 border border-amber-700/50 rounded-xl px-4 py-3 text-xs text-amber-200 flex items-center justify-between gap-2">
            <span>⚠️ Periode <b>${this.esc(this.period)}</b> ist abgeschlossen und mit Warnhinweis gesperrt. Für Nachbuchungen bitte im letzten Schritt wieder öffnen.</span>
          </div>
        ` : '')}

        <!-- Stepper-Leiste -->
        <div id="closing-stepper" class="grid grid-cols-2 sm:grid-cols-${this.mode === 'annual' ? '4' : '3'} lg:grid-cols-${steps.length} gap-2"></div>

        <!-- Aktiver Schritt -->
        <div id="closing-step-body" class="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5"></div>

        <!-- Wizard-Navigation -->
        <div class="flex justify-between items-center">
          <button type="button" id="btn-step-prev" ${this.activeStepIndex === 0 ? 'disabled' : ''} class="px-4 py-2 text-sm rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 disabled:opacity-40 text-zinc-300">
            ← Zurück
          </button>
          <span class="text-xs text-zinc-500">Schritt ${this.activeStepIndex + 1} von ${steps.length}</span>
          <button type="button" id="btn-step-next" ${this.activeStepIndex >= steps.length - 1 ? 'disabled' : ''} class="px-4 py-2 text-sm rounded-xl stash-brand-grad font-semibold transition hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed">
            Weiter →
          </button>
        </div>
      </div>
    `;

    this.renderStepperHeader();
    step.render(this.container.querySelector('#closing-step-body'), ctx);

    const switchMode = async (nextMode) => {
      if (this.mode === nextMode) return;
      this.mode = nextMode;
      if (nextMode === 'annual') {
        this.period = `${this.getYear()}-12`;
      }
      this.activeStepIndex = 0;
      await this.refresh();
    };

    this.container.querySelector('#btn-mode-monthly')?.addEventListener('click', () => switchMode('monthly'));
    this.container.querySelector('#btn-mode-annual')?.addEventListener('click', () => switchMode('annual'));
    this.container.querySelector('#btn-quick-annual')?.addEventListener('click', () => switchMode('annual'));

    this.container.querySelector('#closing-period-input')?.addEventListener('change', async (e) => {
      if (!e.target.value) return;
      this.period = e.target.value;
      await this.refresh();
    });

    this.container.querySelector('#btn-closing-refresh')?.addEventListener('click', () => this.refresh());
    this.container.querySelector('#btn-step-prev')?.addEventListener('click', () => {
      if (this.activeStepIndex > 0) {
        this.activeStepIndex--;
        this.render();
      }
    });
    this.container.querySelector('#btn-step-next')?.addEventListener('click', () => {
      if (this.activeStepIndex < steps.length - 1) {
        this.activeStepIndex++;
        this.render();
      }
    });
  }

  renderStepperHeader() {
    const stepperEl = this.container?.querySelector('#closing-stepper');
    if (!stepperEl) return;
    const ctx = this.getContext();
    const steps = this.getActiveSteps();

    stepperEl.innerHTML = steps.map((s, idx) => {
      const ev = s.evaluate(ctx);
      const active = idx === this.activeStepIndex;
      const badgeColor =
        ev.status === 'ok' ? 'text-emerald-400' :
        ev.status === 'blocker' ? 'text-red-400' : 'text-amber-400';

      return `
        <button type="button" data-step-idx="${idx}" class="text-left p-2.5 rounded-xl border transition ${
          active ? 'bg-zinc-800 border-emerald-500/60' : 'bg-zinc-900 border-zinc-800 hover:bg-zinc-800/60'
        }">
          <div class="flex items-center justify-between text-[11px] text-zinc-400">
            <span>Schritt ${idx + 1}</span>
            <span class="font-mono ${badgeColor}">${this.esc(ev.badge)}</span>
          </div>
          <div class="text-xs font-medium text-white mt-0.5 truncate">${this.esc(s.title)}</div>
        </button>
      `;
    }).join('');

    stepperEl.querySelectorAll('[data-step-idx]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.activeStepIndex = Number(btn.dataset.stepIdx);
        this.render();
      });
    });
  }
}

function getDefaultClosingPeriod() {
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
}