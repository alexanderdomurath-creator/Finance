// closingWizard.js – Modularer Monatsabschluss-Wizard für Stash
import { LedgerService } from './ledger.js';
import { stepOpenDocs } from './closingSteps/stepOpenDocs.js';
import { stepClear4990 } from './closingSteps/stepClear4990.js';
import { stepInventory1400 } from './closingSteps/stepInventory1400.js';
import { stepAfa } from './closingSteps/stepAfa.js';
import { stepPeriodChecks } from './closingSteps/stepPeriodChecks.js';
import { stepFinalize } from './closingSteps/stepFinalize.js';

// Erweiterbare Step-Registry: Neue Module (z. B. AfA / FI-AA, Pfand 1300) einfach hier einhängen.
export const CLOSING_STEPS = [
  stepOpenDocs,
  stepClear4990,
  stepInventory1400,
  stepAfa,
  stepPeriodChecks,
  stepFinalize
];

export class ClosingWizardController {
  constructor(supabase, { toast, esc, eur }) {
    this.sb = supabase;
    this.ledger = new LedgerService(supabase);
    this.toast = toast;
    this.esc = esc;
    this.eur = eur;

    this.period = getDefaultClosingPeriod();
    this.activeStepIndex = 0;
    this.accounts = [];
    this.costObjects = [];
    this.history = [];
    this.preview = null;
    this.afa = null;
    this.checklist = {};
    this.container = null;
  }

  async init(containerEl) {
    this.container = containerEl;
    this.container.innerHTML = `<div class="bg-zinc-900 border border-zinc-800 rounded-xl p-4 text-sm text-zinc-400">Lade Monatsabschluss-Wizard…</div>`;
    try {
      await Promise.all([this.loadMasterData(), this.loadPeriodData()]);
      this.render();
    } catch (err) {
      this.container.innerHTML = `<div class="bg-zinc-900 border border-red-900/50 rounded-xl p-4 text-sm text-amber-400">Wizard konnte nicht geladen werden: ${this.esc(err.message || err)}</div>`;
    }
  }

  async loadMasterData() {
    const [accRes, costRes, histRes] = await Promise.all([
      this.sb.from('fin_accounts').select('id, name, account_class, parent_id').eq('is_active', true).order('id'),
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
      period: this.period,
      accounts: this.accounts,
      costObjects: this.costObjects,
      history: this.history,
      preview: this.preview,
      afa: this.afa,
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
    const closing = this.preview?.closing;
    const isLocked = closing?.status === 'closed' && closing?.is_locked;
    const step = CLOSING_STEPS[this.activeStepIndex] || CLOSING_STEPS[0];

    this.container.innerHTML = `
      <div class="space-y-4">
        <!-- Kopfbereich: Periodenwahl & Status -->
        <div class="bg-zinc-900 border border-zinc-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-base font-semibold text-white">Monatsabschluss-Wizard</h2>
            <p class="text-xs text-zinc-400">Geführter Periodenabschluss in ${CLOSING_STEPS.length} Schritten</p>
          </div>
          <div class="flex items-center gap-2">
            <label class="text-xs text-zinc-400" for="closing-period-input">Periode</label>
            <input id="closing-period-input" type="month" value="${this.esc(this.period)}" class="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-sm text-white font-mono">
            <button type="button" id="btn-closing-refresh" class="bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-zinc-200">Aktualisieren</button>
          </div>
        </div>

        ${isLocked ? `
          <div class="bg-amber-950/40 border border-amber-700/50 rounded-xl px-4 py-3 text-xs text-amber-200 flex items-center justify-between gap-2">
            <span>⚠️ Periode <b>${this.esc(this.period)}</b> ist abgeschlossen und mit Warnhinweis gesperrt. Für Nachbuchungen bitte zuerst in Schritt 5 wieder öffnen.</span>
          </div>
        ` : ''}

        <!-- Stepper-Leiste -->
        <div id="closing-stepper" class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2"></div>

        <!-- Aktiver Schritt -->
        <div id="closing-step-body" class="bg-zinc-900 border border-zinc-800 rounded-xl p-5"></div>

        <!-- Wizard-Navigation -->
        <div class="flex justify-between items-center">
          <button type="button" id="btn-step-prev" ${this.activeStepIndex === 0 ? 'disabled' : ''} class="px-4 py-2 text-sm rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 disabled:opacity-40 text-zinc-300">
            ← Zurück
          </button>
          <span class="text-xs text-zinc-500">Schritt ${this.activeStepIndex + 1} von ${CLOSING_STEPS.length}</span>
          <button type="button" id="btn-step-next" ${this.activeStepIndex >= CLOSING_STEPS.length - 1 ? 'disabled' : ''} class="px-4 py-2 text-sm rounded-xl stash-brand-grad font-semibold transition hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed">
            Weiter →
          </button>
        </div>
      </div>
    `;

    this.renderStepperHeader();
    step.render(this.container.querySelector('#closing-step-body'), ctx);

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
      if (this.activeStepIndex < CLOSING_STEPS.length - 1) {
        this.activeStepIndex++;
        this.render();
      }
    });
  }

  renderStepperHeader() {
    const stepperEl = this.container?.querySelector('#closing-stepper');
    if (!stepperEl) return;
    const ctx = this.getContext();

    stepperEl.innerHTML = CLOSING_STEPS.map((s, idx) => {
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
