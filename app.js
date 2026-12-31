// Stash – Hauptbuch-UI & Supabase-Integration
import { LedgerService, diag } from './ledger.js?v=20261231-012';
import { BankImporter, BANK_PROFILES } from './importer.js?v=20261231-012';
import { JournalController } from './journalView.js?v=20261231-012';
import { DashboardController } from './dashboard.js?v=20261231-012';
import { StatementsController } from './statements.js?v=20261231-012';
import { CostObjectController } from './costObjects.js?v=20261231-012';
import { AssetsController } from './assetsView.js?v=20261231-012';
import { CarbonController } from './carbonView.js?v=20261231-012';
import { ChatController } from './chatView.js?v=20261231-012';
import { loadUserProfile, clearProfileLocalCache, getProfileAvatar, resizeAvatarFile, saveProfileAvatarToProfile } from './profile.js?v=20261231-012';
import { createImportView } from './importView.js?v=20261231-012';
import { createInvoiceView } from './invoiceView.js?v=20261231-012';
import { createAccountsView } from './accountsView.js?v=20261231-012';
import { createDepotView } from './depotView.js?v=20261231-012';
import { DemoStorage, isDemoMode, DEMO_FLAG_KEY, DEMO_STATE_KEY } from './demoStorage.js?v=20261231-012';
import { confirmDialog } from './confirmDialog.js?v=20261231-012';
import { openCaptureSourceDialog } from './capture.js?v=20261231-012';
import { openManualBookingModal } from './manualBookingModal.js?v=20261231-012';

const APP_VERSION = 'v20261231-012';
const CACHE_VER = '20261231-012';

const SUPABASE_URL = 'https://odaxtofsxgzptrmwmpge.supabase.co';           // gleiches Projekt wie Fuel & Flow
const SUPABASE_ANON_KEY = 'sb_publishable_g6QltrJ_o277vLibdAx8AQ_XY74jXcq'; // publishable Key, Schutz liegt in RLS

let demoStorage = null;
const demoMode = isDemoMode();
if (demoMode) {
  try { sessionStorage.setItem(DEMO_FLAG_KEY, '1'); } catch {}
}

function exitDemoMode() {
  try {
    sessionStorage.removeItem(DEMO_FLAG_KEY);
    sessionStorage.removeItem(DEMO_STATE_KEY);
  } catch {}
  const url = new URL(location.href);
  url.searchParams.delete('demo');
  location.href = url.toString();
}

// Der Standard-Auth-Lock (navigator.locks) kann bei installierter App + offenem Browser-Tab hängen und
// alle Abfragen blockieren. Für diese Ein-Nutzer-App reicht ein No-Op-Lock.
// Im Demo-Modus fängt der DemoStorage-Adapter sämtliche Supabase-Abfragen lokal ab.
const sb = demoMode
  ? {
      get auth() { return demoStorage.auth; },
      from: (...args) => demoStorage.from(...args),
      rpc: (...args) => demoStorage.rpc(...args)
    }
  : window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { lock: async (_name, _timeout, fn) => await fn() }
    });

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const CARD = 'stash-card rounded-2xl p-4';
const INPUT = 'bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2';
const BTN = 'stash-brand-grad font-semibold rounded-xl px-3.5 py-2 text-sm transition hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed';

const SALARY_PRIVACY_KEY = 'stash.hideSalary.v1';
let hideSalary = false;
try { hideSalary = localStorage.getItem(SALARY_PRIVACY_KEY) === '1'; } catch {}
const VAPE_PRIVACY_KEY = 'stash.hideVape.v1';
let hideVape = false;
try { hideVape = localStorage.getItem(VAPE_PRIVACY_KEY) === '1'; } catch {}
let vapeAccountIds = new Set(['4550']);
const isVapeName = (name = '') => /\bvape\b/i.test(String(name || ''));
const isVapeAccount = (id, name = '') => isVapeName(name) || vapeAccountIds.has(String(id || ''));
const isVapeDoc = (doc) => Array.isArray(doc?.fin_document_items) && doc.fin_document_items.some(it => isVapeAccount(it?.account_id, it?.account_name));

window.FinPrivacy = {
  MASK: '•••• €',
  isSalaryHidden: () => hideSalary,
  isSalaryAccount: (id, name = '') => String(id || '') === '3000' || /\b(?:lohn|gehalt)\b/i.test(String(name || '')),
  isSalaryDoc: (doc) => Array.isArray(doc?.fin_document_items) && doc.fin_document_items.some(it => String(it?.account_id || '') === '3000'),
  isVapeHidden: () => hideVape,
  isVapeAccount,
  isVapeDoc,
  getVapeAccountIds: () => [...vapeAccountIds],
  setAccounts: (accs = []) => {
    const ids = new Set((accs || []).filter(a => isVapeName(a?.name)).map(a => String(a.id)));
    vapeAccountIds = ids.size ? ids : new Set(['4550']);
  },
  filterAccounts: (accs = []) => hideVape ? (accs || []).filter(a => !isVapeAccount(a?.id, a?.name)) : (accs || []),
  filterDocs: (docs = []) => hideVape ? (docs || []).filter(d => !isVapeDoc(d)) : (docs || [])
};

function toast(msg, opts = null) {
  const t = $('toast');
  if (!t) return;
  const text = String(msg || '');
  const isError = /(fehlgeschlagen|fehler|nicht möglich|ungültig|bitte )/i.test(text);
  const isWarn = !isError && /^(keine |hinweis)/i.test(text);
  const tone = isError
    ? 'bg-red-950/95 border-red-500/75 text-red-100'
    : isWarn
      ? 'bg-amber-950/95 border-amber-500/75 text-amber-100'
      : 'bg-emerald-950/95 border-emerald-500/75 text-emerald-100';
  const actionLabel = opts && typeof opts === 'object' ? opts.actionLabel : '';
  const onAction = opts && typeof opts === 'object' && typeof opts.onAction === 'function' ? opts.onAction : null;
  t.className = `fixed z-[100] stash-toast-pos left-1/2 -translate-x-1/2 max-w-[92vw] sm:max-w-lg rounded-2xl px-4 py-2.5 text-sm font-medium shadow-2xl shadow-black/70 backdrop-blur-sm border cursor-pointer ${tone}`;
  t.textContent = '';
  if (actionLabel && onAction) {
    const wrap = document.createElement('div');
    wrap.className = 'flex items-center justify-between gap-3';
    const span = document.createElement('span');
    span.textContent = text;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = actionLabel;
    btn.className = 'shrink-0 px-2.5 py-1 rounded-lg text-xs font-semibold bg-white/15 hover:bg-white/25 border border-white/25 transition whitespace-nowrap';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      t.classList.add('hidden');
      onAction();
    });
    wrap.appendChild(span);
    wrap.appendChild(btn);
    t.appendChild(wrap);
  } else {
    t.textContent = text;
  }
  t.onclick = () => t.classList.add('hidden');
  clearTimeout(toast._t);
  const durationMs = (opts && Number.isFinite(opts.durationMs)) ? opts.durationMs : (actionLabel ? 8000 : (isError ? 5500 : 4000));
  toast._t = setTimeout(() => t.classList.add('hidden'), durationMs);
}

const ledger = new LedgerService(sb);
const importer = new BankImporter(sb, ledger);
const journal = new JournalController(sb, ledger, toast);
journal.onOpenImportCoverage = () => {
  navigateTo('import');
  requestAnimationFrame(() => {
    document.getElementById('imp-coverage')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
};
const costObjects = new CostObjectController(sb, toast, async () => {
  // Offene/gecachte Reporting- und Belegansichten nach Auftragsharmonisierung invalidieren
  try {
    if (dashboard) { dashboard.docs = null; dashboard.costObjects = []; }
    if (statements) { statements.docs = null; }
    if (journal?.container) {
      if (typeof journal.loadCostObjects === 'function') await journal.loadCostObjects();
      if (typeof journal.refresh === 'function') await journal.refresh();
    } else {
      if (journal) journal.costObjects = [];
    }
    if (typeof carbonView?.invalidate === 'function') carbonView.invalidate();
  } catch (err) {
    console.warn('Nachladen nach Auftragsharmonisierung fehlgeschlagen:', err);
  }
});
const carbonView = new CarbonController(sb, toast);
const appState = demoMode ? { assets: [] } : window.FinAssets.migrateAssetsState({ assets: window.FinAssets.readAssetsFromStorage() });
const realAssets = new AssetsController(sb, toast, (list) => {
  appState.assets = list;
  dashboard.realAssets = list;
});

function openDocumentInJournal(docId) {
  const returnTab = currentTab;
  journal.pendingDocId = docId;
  journal.filterMode = 'active';
  journal.returnTo = returnTab !== 'tx'
    ? {
        tab: returnTab,
        label: NAV_BY_ID[returnTab]?.label || 'Übersicht',
        onReturn: () => {
          if (history.state?.fromTab === returnTab) history.back();
          else navigateTo(returnTab);
        }
      }
    : null;
  navigateTo('tx', { state: { fromTab: returnTab, docId } });
}

function handleReportNavigate(tab, navOpts) {
  if (navOpts && typeof navOpts === 'object' && navOpts.docId) {
    if (navOpts.filter) journal.filterMode = navOpts.filter;
    openDocumentInJournal(navOpts.docId);
    return;
  }
  if (navOpts && typeof navOpts === 'object' && navOpts.journalFilters) {
    const returnTab = currentTab;
    journal.pendingFilters = navOpts.journalFilters;
    journal.filterMode = navOpts.filter || 'active';
    journal.returnTo = returnTab !== 'tx'
      ? {
          tab: returnTab,
          label: NAV_BY_ID[returnTab]?.label || 'Übersicht',
          onReturn: () => {
            if (history.state?.fromTab === returnTab) history.back();
            else navigateTo(returnTab);
          }
        }
      : null;
    navigateTo('tx', { state: { fromTab: returnTab } });
    return;
  }
  const requestedFilter = typeof navOpts === 'string'
    ? navOpts
    : (navOpts && typeof navOpts === 'object' ? navOpts.filter : null);
  if (requestedFilter === 'unassigned' || requestedFilter === 'open') journal.activateClearingMode();
  else if (requestedFilter) journal.filterMode = requestedFilter;
  navigateTo(tab);
}

const dashboard = new DashboardController(sb, toast, handleReportNavigate);
const statements = new StatementsController(sb, toast, handleReportNavigate);
const chat = new ChatController(
  sb,
  toast,
  () => window.FinPrivacy.filterAccounts(accounts),
  {
    onApplyJournalFilter: async (patch, source) => {
      if (currentTab !== 'tx') {
        journal.pendingAiFilter = { patch, source };
        currentTab = 'tx';
        try { history.pushState({ tab: 'tx' }, '', '#tx'); } catch {}
        updateTabStates();
        updateBackToTop();
        await renderTx();
        window.scrollTo({ top: 0 });
        return {
          reset: Boolean(patch?.reset),
          source: journal.filterSource,
          matchedCount: journal.documents.length,
          expandedAccounts: journal.aiFilterMeta?.expandedAccounts || [],
          appliedFilters: {
            account: journal.filters.account,
            category: journal.filters.category,
            costCenter: journal.filters.costCenter,
            internalOrder: journal.filters.internalOrder,
            dateFrom: journal.filters.dateFrom,
            dateTo: journal.filters.dateTo,
            minAmount: journal.filters.minAmount,
            maxAmount: journal.filters.maxAmount,
            textQuery: journal.filters.textQuery,
            includeChildren: journal.filters.includeChildren
          }
        };
      }
      return journal.applyJournalFilter(patch, source);
    }
  }
);

let accounts = [];
const VALID_TABS = new Set(['dash', 'import', 'invoices', 'tx', 'depot', 'assets', 'statements', 'co', 'co2', 'closing', 'accounts']);
function parseInitialHashAndDocQuery() {
  const rawHash = location.hash.slice(1);
  const [hashPath, hashQuery = ''] = rawHash.split('?');
  const searchParams = new URLSearchParams(location.search);
  const hashParams = new URLSearchParams(hashQuery);
  const docParam = String(hashParams.get('doc') || searchParams.get('doc') || '').trim();
  const normalizedTab = hashPath === 'journal' ? 'tx' : hashPath;
  const tab = docParam && (!normalizedTab || normalizedTab === 'tx')
    ? 'tx'
    : (VALID_TABS.has(normalizedTab) ? normalizedTab : (docParam ? 'tx' : 'dash'));
  return { tab, docParam };
}
const _initialNav = parseInitialHashAndDocQuery();
if (_initialNav.docParam) {
  journal.pendingDocQuery = _initialNav.docParam;
}
let currentTab = _initialNav.tab;
try {
  if (!history.state?.tab) {
    history.replaceState(
      { tab: currentTab },
      '',
      _initialNav.docParam ? `#${currentTab}?doc=${encodeURIComponent(_initialNav.docParam)}` : `#${currentTab}`
    );
  }
} catch {}

function navigateTo(tab, { push = true, state = {} } = {}) {
  if (!VALID_TABS.has(tab)) return;
  if (typeof document !== 'undefined' && document.body) document.body.style.overflow = '';
  const changed = tab !== currentTab;
  if (changed && currentTab === 'tx' && typeof journal?.detachKeydownListener === 'function') {
    journal.detachKeydownListener();
  }
  currentTab = tab;
  try {
    if (push) history.pushState({ tab, ...state }, '', `#${tab}`);
    else history.replaceState({ tab, ...state }, '', `#${tab}`);
  } catch {}
  render();
  if (changed) window.scrollTo({ top: 0 });
}

window.addEventListener('popstate', (e) => {
  document.getElementById('doc-modal')?.classList.add('hidden');
  const hashTab = location.hash.slice(1);
  const nextTab = e.state?.tab && VALID_TABS.has(e.state.tab)
    ? e.state.tab
    : (VALID_TABS.has(hashTab) ? hashTab : 'dash');
  journal.returnTo = null;
  journal.returnToOpenItems = null;
  if (currentTab === 'tx' && nextTab !== 'tx' && typeof journal?.detachKeydownListener === 'function') {
    journal.detachKeydownListener();
  }
  currentTab = nextTab;
  if (nextTab === 'dash') dashboard.applyHistoryState(e.state);
  render();
});

// ---------- Auth ----------
function closeHeaderMenu() {
  const menu = $('headerMenu');
  const btn = $('btn-header-menu');
  if (menu) menu.classList.add('hidden');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

const EYE_ON_SVG = '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_SVG = '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';

function updateSalaryPrivacyBtn() {
  const btn = $('btn-salary-privacy');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(hideSalary));
  btn.title = hideSalary ? 'Gehaltsinformationen einblenden' : 'Gehaltsinformationen ausblenden';
  btn.innerHTML = hideSalary ? EYE_OFF_SVG : EYE_ON_SVG;
  btn.classList.toggle('text-zinc-500', hideSalary);
  btn.classList.toggle('text-zinc-600', !hideSalary);
}

$('btn-salary-privacy')?.addEventListener('click', () => {
  hideSalary = !hideSalary;
  try { localStorage.setItem(SALARY_PRIVACY_KEY, hideSalary ? '1' : '0'); } catch {}
  updateSalaryPrivacyBtn();
  if (!$('view-main')?.classList.contains('hidden')) render();
});
updateSalaryPrivacyBtn();

function updateVapePrivacyBtn() {
  const btn = $('btn-vape-privacy');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(hideVape));
  btn.style.backgroundColor = hideVape ? 'rgba(16, 185, 129, 0.75)' : 'rgba(113, 113, 122, 0.45)';
}

$('btn-vape-privacy')?.addEventListener('click', () => {
  hideVape = !hideVape;
  try { localStorage.setItem(VAPE_PRIVACY_KEY, hideVape ? '1' : '0'); } catch {}
  updateVapePrivacyBtn();
  if (!$('view-main')?.classList.contains('hidden')) render();
});
updateVapePrivacyBtn();
window.addEventListener('stash:dash-view-change', () => updateHeaderBackBtn());

const USER_SVG = '<svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';

function updateProfileAvatarUI() {
  const url = getProfileAvatar();
  const btn = $('btn-header-menu');
  if (btn) {
    btn.innerHTML = url
      ? `<img src="${esc(url)}" alt="Profilfoto" class="w-full h-full object-cover">`
      : USER_SVG;
  }
  const preview = $('header-menu-avatar');
  if (preview) {
    preview.innerHTML = url
      ? `<img src="${esc(url)}" alt="Profilfoto" class="w-full h-full object-cover">`
      : USER_SVG;
  }
  $('btn-header-avatar-remove')?.classList.toggle('hidden', !url);
}
window.FinProfileUI = { refreshAvatar: updateProfileAvatarUI };

$('btn-header-avatar')?.addEventListener('click', async () => {
  const picked = await openCaptureSourceDialog({
    title: 'Profilfoto wählen',
    subtitle: 'Kamera, Galerie / Fotos oder Bilddatei auswählen.',
    allowPdf: false,
    facing: 'user'
  });
  const file = picked?.file;
  if (!file) return;
  try {
    const dataUrl = await resizeAvatarFile(file, 160, 0.82);
    const res = await saveProfileAvatarToProfile(sb, dataUrl);
    updateProfileAvatarUI();
    if (currentTab === 'accounts') renderAccounts();
    toast(res.synced ? 'Profilfoto im Profil gespeichert' : 'Profilfoto lokal gespeichert');
  } catch (err) {
    toast('Profilfoto speichern fehlgeschlagen: ' + (err.message || err));
  }
});

$('btn-header-avatar-remove')?.addEventListener('click', async () => {
  try {
    const res = await saveProfileAvatarToProfile(sb, '');
    updateProfileAvatarUI();
    if (currentTab === 'accounts') renderAccounts();
    toast(res.synced ? 'Profilfoto aus dem Profil entfernt' : 'Profilfoto lokal entfernt');
  } catch (err) {
    toast('Profilfoto entfernen fehlgeschlagen: ' + (err.message || err));
  }
});

const THEME_STORAGE_KEY = 'stash.theme.v1';
const SUN_SVG = '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
const MOON_SVG = '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';

function isLightTheme() {
  return document.documentElement.getAttribute('data-theme') === 'light';
}

function updateThemeToggleBtn() {
  const btn = $('btn-theme-toggle');
  const light = isLightTheme();
  const meta = $('meta-theme-color');
  if (meta) meta.setAttribute('content', light ? '#F6F4EF' : '#0B0C0E');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(light));
  btn.title = light ? 'Zum Dunkelmodus wechseln' : 'Zum Hellmodus wechseln';
  btn.innerHTML = light ? MOON_SVG : SUN_SVG;
}

$('btn-theme-toggle')?.addEventListener('click', () => {
  const nextLight = !isLightTheme();
  if (nextLight) document.documentElement.setAttribute('data-theme', 'light');
  else document.documentElement.removeAttribute('data-theme');
  try { localStorage.setItem(THEME_STORAGE_KEY, nextLight ? 'light' : 'dark'); } catch {}
  updateThemeToggleBtn();
});
updateThemeToggleBtn();

$('btn-brand-home')?.addEventListener('click', () => {
  if ($('view-main')?.classList.contains('hidden')) return;
  journal.returnTo = null;
  dashboard.resetHome();
  navigateTo('dash', { push: false, state: { ovpView: 'launchpad' } });
});

$('btn-header-back')?.addEventListener('click', () => {
  if (currentTab === 'tx' && journal.returnTo?.onReturn) {
    journal.returnTo.onReturn();
    return;
  }
  if (currentTab === 'dash' && dashboard.canGoBack()) {
    dashboard.goBack();
    return;
  }
  if (history.state?.fromTab && VALID_TABS.has(history.state.fromTab)) {
    history.back();
  } else {
    dashboard.resetHome();
    navigateTo('dash', { push: false, state: { ovpView: 'launchpad' } });
  }
});

$('btn-header-menu')?.addEventListener('click', () => {
  const menu = $('headerMenu');
  const btn = $('btn-header-menu');
  if (!menu || !btn) return;
  const opening = menu.classList.contains('hidden');
  menu.classList.toggle('hidden', !opening);
  btn.setAttribute('aria-expanded', String(opening));
});

function renderSandboxBanner() {
  const banner = $('demo-banner');
  if (!banner || !demoStorage) return;
  banner.classList.remove('hidden');
  const verEl = $('demo-seed-version');
  if (verEl) verEl.textContent = `(v${demoStorage.getSeedVersion()})`;
  const btnReset = $('btn-demo-reset');
  const btnExport = $('btn-demo-export');
  const btnExit = $('btn-demo-exit');
  if (btnReset) btnReset.onclick = resetDemoData;
  if (btnExport) btnExport.onclick = exportDemoSeed;
  if (btnExit) btnExit.onclick = exitDemoMode;
}

async function resetDemoData() {
  if (!demoStorage) return;
  demoStorage.reset(new Date());
  await loadAccounts();
  await refreshOpenBadge();
  render();
  toast('Demodaten zurückgesetzt');
}

function exportDemoSeed() {
  if (!demoStorage) return;
  const exported = demoStorage.exportTemplate(new Date());
  const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `demo-seed.v${exported.seedVersion}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Vorlage v${exported.seedVersion} exportiert`);
}

const VERSION_CHECK_THROTTLE_MS = 60_000;
const SW_CURRENT_CACHE = `finance-shell-${APP_VERSION}`;
const SW_MIGRATION_KEY = 'stash_sw_migration_v1';
const SW_MIGRATION_VERSION = 1;
const SW_RELOAD_GUARD_KEY = 'stash_sw_reload_guard_v1';
const SW_MIGRATION_RELOAD_GUARD_KEY = 'stash_sw_migration_reloaded_v1';
const SW_CONTROLLER_TIMEOUT_MS = 4000;

let versionState = 'checking';
let remoteAppVersion = null;
let lastVersionCheckAt = 0;
let versionCheckInFlight = null;
let swRegistration = null;
let swWaitingWorker = null;
let swUpdateRequested = false;
let swTargetVersion = null;
let swReloading = false;
let swControllerListenerBound = false;
let swUpdateFallbackTimer = null;

function formatShortVersion(ver) {
  return String(ver || '').replace(/^v\d{8}-(\d+)$/, 'v$1') || String(ver || '');
}

function getWaitingWorker(reg = swRegistration) {
  if (!reg?.waiting) return null;
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return null;
  return reg.waiting;
}

function safeReloadOnce(guardKey, tag) {
  if (swReloading) return false;
  try {
    if (sessionStorage.getItem(guardKey) === tag) return false;
    sessionStorage.setItem(guardKey, tag);
  } catch {}
  swReloading = true;
  location.reload();
  return true;
}

function isSwMigrationDone() {
  try {
    const raw = localStorage.getItem(SW_MIGRATION_KEY);
    if (!raw) return false;
    if (raw === 'done') return true;
    const parsed = JSON.parse(raw);
    return parsed?.version === SW_MIGRATION_VERSION && parsed?.status === 'done';
  } catch {
    return false;
  }
}

function markSwMigrationDone(cleanedCaches = []) {
  try {
    localStorage.setItem(SW_MIGRATION_KEY, JSON.stringify({
      version: SW_MIGRATION_VERSION,
      status: 'done',
      appVersion: APP_VERSION,
      cleanedCaches,
      at: new Date().toISOString()
    }));
  } catch {}
}

async function runSwSelfHealMigration() {
  if (isSwMigrationDone()) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const cleanedCaches = [];
  try {
    if (window.caches) {
      const keys = await caches.keys();
      const stale = keys.filter(k => k !== SW_CURRENT_CACHE);
      await Promise.all(stale.map(async (k) => {
        const deleted = await caches.delete(k).catch(() => false);
        if (deleted) cleanedCaches.push(k);
      }));
    }
    if ('serviceWorker' in navigator) {
      const expectedScript = new URL('./sw.js', location.href).href;
      const regs = await navigator.serviceWorker.getRegistrations().catch(() => []);
      await Promise.all(regs.map(async (reg) => {
        const scriptUrl = reg.active?.scriptURL || reg.waiting?.scriptURL || reg.installing?.scriptURL || '';
        const isCurrentScript = scriptUrl && scriptUrl.split('?')[0] === expectedScript.split('?')[0];
        if (!isCurrentScript) {
          await reg.unregister().catch(() => {});
        } else {
          await reg.update().catch(() => {});
        }
      }));
    }
  } catch {
    // Migration darf App-Start niemals blockieren
    return;
  }

  markSwMigrationDone(cleanedCaches);

  if (cleanedCaches.length > 0 && 'serviceWorker' in navigator && navigator.serviceWorker.controller) {
    safeReloadOnce(SW_MIGRATION_RELOAD_GUARD_KEY, `v${SW_MIGRATION_VERSION}`);
  }
}

function notifyWaitingWorker(worker, remoteVer = null) {
  if (!worker || !navigator.serviceWorker?.controller) return;
  swWaitingWorker = worker;
  if (remoteVer) remoteAppVersion = remoteVer;
  versionState = 'outdated';
  renderVersionBadge();
}

function watchSwRegistration(reg) {
  if (!reg) return;
  swRegistration = reg;
  const waiting = getWaitingWorker(reg);
  if (waiting) {
    notifyWaitingWorker(waiting);
  }
  reg.addEventListener('updatefound', () => {
    const newWorker = reg.installing;
    if (!newWorker) return;
    newWorker.addEventListener('statechange', () => {
      if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
        notifyWaitingWorker(newWorker);
      }
    });
  });
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  if (!swControllerListenerBound) {
    swControllerListenerBound = true;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!swUpdateRequested) return;
      swUpdateRequested = false;
      clearTimeout(swUpdateFallbackTimer);
      swUpdateFallbackTimer = null;
      safeReloadOnce(SW_RELOAD_GUARD_KEY, swTargetVersion || APP_VERSION);
    });
  }
  try {
    const reg = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
    watchSwRegistration(reg);
    return reg;
  } catch {
    return null;
  }
}

function renderVersionBadge() {
  const versionBadge = $('appVersionBadge');
  if (versionBadge) versionBadge.textContent = APP_VERSION;
  const pill = $('btn-app-version');
  const label = $('app-version-label');
  if (!pill || !label) return;
  const shortVer = formatShortVersion(APP_VERSION);
  pill.dataset.state = versionState;
  if (versionState === 'outdated') {
    label.textContent = 'Update';
    pill.title = `Update verfügbar${remoteAppVersion ? `: ${remoteAppVersion}` : ''} (aktuell: ${APP_VERSION}) – Klicken zum Aktualisieren`;
    pill.setAttribute('aria-label', `Update verfügbar${remoteAppVersion ? `: ${remoteAppVersion}` : ''}`);
  } else if (versionState === 'current') {
    label.textContent = shortVer;
    pill.title = `Version ${APP_VERSION} (aktuell) – Klicken zum Prüfen`;
    pill.setAttribute('aria-label', `App-Version ${APP_VERSION}, aktuell`);
  } else if (versionState === 'offline') {
    label.textContent = shortVer;
    pill.title = `Version ${APP_VERSION} (Offline / nicht prüfbar) – Klicken zum Prüfen`;
    pill.setAttribute('aria-label', `App-Version ${APP_VERSION}, offline`);
  } else {
    label.textContent = shortVer;
    pill.title = `Version ${APP_VERSION} – Prüfung läuft…`;
    pill.setAttribute('aria-label', `App-Version ${APP_VERSION}, Prüfung läuft`);
  }
}

async function fetchRemoteVersion() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch('./sw.js', { cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) return null;
    const text = await res.text();
    const match = text.match(/SHELL_CACHE\s*=\s*['"]finance-shell-(v[^'"]+)['"]/);
    return match ? match[1] : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function checkAppVersion({ force = false, manual = false } = {}) {
  if (versionCheckInFlight) return versionCheckInFlight;
  if (!force && !manual && (Date.now() - lastVersionCheckAt < VERSION_CHECK_THROTTLE_MS)) {
    return versionState;
  }
  lastVersionCheckAt = Date.now();
  if (!getWaitingWorker()) {
    versionState = 'checking';
    renderVersionBadge();
  }

  versionCheckInFlight = (async () => {
    const remote = await fetchRemoteVersion();
    const waitingNow = getWaitingWorker();
    if (waitingNow) {
      swWaitingWorker = waitingNow;
      if (remote) remoteAppVersion = remote;
      versionState = 'outdated';
    } else if (!remote) {
      remoteAppVersion = null;
      versionState = 'offline';
    } else if (remote !== APP_VERSION) {
      remoteAppVersion = remote;
      if ('serviceWorker' in navigator && navigator.serviceWorker.controller && swRegistration) {
        await swRegistration.update().catch(() => {});
        const updatedWaiting = getWaitingWorker();
        if (updatedWaiting) {
          swWaitingWorker = updatedWaiting;
          versionState = 'outdated';
        } else {
          versionState = 'current';
        }
      } else {
        versionState = 'outdated';
      }
    } else {
      remoteAppVersion = remote;
      versionState = 'current';
    }
    renderVersionBadge();
    if (manual) {
      if (versionState === 'outdated') toast(`Hinweis: Update verfügbar${remoteAppVersion ? ` (${remoteAppVersion})` : ''}`);
      else if (versionState === 'current') toast(`App ist aktuell (${APP_VERSION})`);
      else toast('Hinweis: Versionsprüfung offline nicht möglich');
    }
    return versionState;
  })();

  try {
    return await versionCheckInFlight;
  } finally {
    versionCheckInFlight = null;
  }
}

async function applyAppUpdate() {
  const targetVer = remoteAppVersion || APP_VERSION;
  const ok = await confirmDialog({
    title: 'App aktualisieren?',
    message: `Es ist eine neue Version verfügbar.\n\nAktuell: ${APP_VERSION}\nNeu: ${remoteAppVersion || 'bereit'}\n\nDie Seite wird neu geladen.`,
    confirmLabel: 'Aktualisieren',
    cancelLabel: 'Abbrechen'
  });
  if (!ok) return;

  swUpdateRequested = true;
  swTargetVersion = targetVer;

  try {
    let waiting = swWaitingWorker || getWaitingWorker();
    if (!waiting && swRegistration) {
      await swRegistration.update().catch(() => {});
      waiting = getWaitingWorker();
    }
    if (waiting) {
      clearTimeout(swUpdateFallbackTimer);
      swUpdateFallbackTimer = setTimeout(() => {
        swUpdateRequested = false;
        safeReloadOnce(SW_RELOAD_GUARD_KEY, targetVer);
      }, SW_CONTROLLER_TIMEOUT_MS);
      waiting.postMessage({ type: 'SKIP_WAITING' });
      return;
    }
    if (window.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.filter(k => k.startsWith('finance-shell-') && k !== SW_CURRENT_CACHE).map(k => caches.delete(k)));
    }
  } catch {}
  swUpdateRequested = false;
  safeReloadOnce(SW_RELOAD_GUARD_KEY, targetVer);
}

function initVersionMonitor() {
  renderVersionBadge();
  const pill = $('btn-app-version');
  if (pill) {
    pill.addEventListener('click', () => {
      if (versionState === 'outdated') applyAppUpdate();
      else checkAppVersion({ manual: true });
    });
  }
  window.addEventListener('focus', () => { checkAppVersion(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkAppVersion();
  });
  checkAppVersion({ force: true });
}

async function boot() {
  initVersionMonitor();
  if (demoMode) {
    try {
      const res = await fetch(`./demo-seed.json?v=${CACHE_VER}`, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`Demodaten konnten nicht geladen werden (${res.status})`);
      const seedData = await res.json();
      demoStorage = new DemoStorage(seedData, { onExit: exitDemoMode });
      renderSandboxBanner();
    } catch (e) {
      $('boot').classList.add('hidden');
      $('login-msg').textContent = e.message || 'Demodaten konnten nicht geladen werden.';
      return;
    }
  }
  let session = null;
  try {
    session = await Promise.race([
      sb.auth.getSession().then(r => r.data.session),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Zeitüberschreitung beim Laden der Anmeldung')), 8000))
    ]);
  } catch (e) {
    $('login-msg').textContent = e.message;
  }
  $('boot').classList.add('hidden');
  await showSession(session);
  // Kein await auf Supabase-Aufrufe direkt im Callback (hält die Sitzungssperre -> Deadlock, alle Abfragen hängen).
  // Außerdem nur bei echtem Wechsel Angemeldet/Abgemeldet neu aufbauen, nicht bei Token-Erneuerung/Fokuswechsel.
  let hadSession = !!session;
  sb.auth.onAuthStateChange((_e, s) => {
    if (!!s === hadSession) return;
    hadSession = !!s;
    setTimeout(() => showSession(s), 0);
  });
}

async function showSession(session) {
  $('view-login').classList.toggle('hidden', !!session);
  $('view-main').classList.toggle('hidden', !session);
  $('bottom-nav')?.classList.toggle('hidden', !session);
  $('userbox').textContent = session ? session.user.email : 'Menü';
  $('btn-salary-privacy')?.classList.toggle('hidden', !session);
  $('btn-vape-privacy')?.classList.toggle('hidden', !session);
  $('header-menu-auth')?.classList.toggle('hidden', !session);
  if ($('header-menu-email')) $('header-menu-email').textContent = session ? session.user.email : '';
  closeHeaderMenu();
  updateHeaderBackBtn();
  if (session) {
    $('btn-logout').onclick = () => {
      closeHeaderMenu();
      clearProfileLocalCache();
      updateProfileAvatarUI();
      sb.auth.signOut();
    };
    await Promise.all([loadAccounts(), loadUserProfile(sb, session.user.id)]);
    updateProfileAvatarUI();
    chat.setVisible(true);
    render();
  } else {
    updateProfileAvatarUI();
    chat.setVisible(false);
  }
}

async function auth(kind) {
  const email = $('email').value.trim(), password = $('password').value;
  const { error } = kind === 'signup'
    ? await sb.auth.signUp({ email, password })
    : await sb.auth.signInWithPassword({ email, password });
  $('login-msg').textContent = error ? error.message : (kind === 'signup' ? 'Bestätigungs-Mail prüfen, dann anmelden.' : '');
}
$('login-form').onsubmit = (e) => { e.preventDefault(); auth('login'); };
$('btn-signup').onclick = () => auth('signup');
$('btn-magic-link')?.addEventListener('click', async () => {
  const email = $('email').value.trim();
  if (!email) { $('login-msg').textContent = 'Bitte zuerst deine E-Mail-Adresse eingeben.'; return; }
  const redirectTo = `${location.origin}${location.pathname}`;
  const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo } });
  $('login-msg').textContent = error ? error.message : 'Magic Link gesendet – bitte Postfach prüfen.';
});
$('btn-reset-pw')?.addEventListener('click', async () => {
  const email = $('email').value.trim();
  if (!email) { $('login-msg').textContent = 'Bitte zuerst deine E-Mail-Adresse eingeben.'; return; }
  const redirectTo = `${location.origin}${location.pathname}`;
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo });
  $('login-msg').textContent = error ? error.message : 'Reset-Link gesendet – bitte Postfach prüfen.';
});
$('btn-start-demo')?.addEventListener('click', () => {
  try { sessionStorage.setItem(DEMO_FLAG_KEY, '1'); } catch {}
  const url = new URL(location.href);
  url.searchParams.set('demo', '1');
  location.href = url.toString();
});
const TAB_BASE = 'tab flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-medium transition border ';
const TAB_ON = TAB_BASE + 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 shadow-sm';
const TAB_OFF = TAB_BASE + 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60';
const MORE_ITEM_BASE = 'tab tab-more w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left transition ';
const MORE_ITEM_ON = MORE_ITEM_BASE + 'bg-emerald-500/15 text-emerald-300 font-medium';
const MORE_ITEM_OFF = MORE_ITEM_BASE + 'text-zinc-300 hover:bg-zinc-800';

const NAV_STORAGE_KEY = 'stash.navConfig.v1';
const NAV_ITEMS = [
  { id: 'dash', label: 'Übersicht', icon: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>' },
  { id: 'tx', label: 'Buchungen', icon: '<path d="M4 6h16M4 12h16M4 18h10"/>' },
  { id: 'import', label: 'Import', icon: '<path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2"/>' },
  { id: 'invoices', label: 'Rechnungen', icon: '<path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>' },
  { id: 'depot', label: 'Depot', icon: '<path d="M3 17l6-6 4 4 8-8"/>' },
  { id: 'assets', label: 'Sachwerte', icon: '<path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/>' },
  { id: 'statements', label: 'Bilanz & GuV', icon: '<path d="M3 3v18h18"/><path d="M7 14h3v4H7zM12 9h3v9h-3zM17 5h3v13h-3z"/>' },
  { id: 'co', label: 'Kontierung', icon: '<path d="M7 7h10M7 12h6M5 4h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2z"/>' },
  { id: 'co2', label: 'CO₂e', icon: '<path d="M11 20A7 7 0 019.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>' },
  { id: 'closing', label: 'Abschluss', icon: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/>' },
  { id: 'accounts', label: 'Konten', icon: '<path d="M4 19.5A2.5 2.5 0 016.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z"/>' }
];
const NAV_BY_ID = Object.fromEntries(NAV_ITEMS.map(x => [x.id, x]));
const NAV_DEFAULT = { order: NAV_ITEMS.map(x => x.id), more: ['invoices', 'statements', 'co', 'co2', 'closing', 'accounts'] };

function loadNavConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem(NAV_STORAGE_KEY) || 'null');
    if (raw && Array.isArray(raw.order)) {
      const seen = new Set();
      const order = raw.order.filter(id => NAV_BY_ID[id] && !seen.has(id) && seen.add(id));
      for (const it of NAV_ITEMS) if (!seen.has(it.id)) order.push(it.id);
      const more = Array.isArray(raw.more) ? raw.more.filter(id => NAV_BY_ID[id]) : NAV_DEFAULT.more.slice();
      return { order, more };
    }
  } catch { /* Fallback auf Standard */ }
  return { order: NAV_DEFAULT.order.slice(), more: NAV_DEFAULT.more.slice() };
}

function saveNavConfig(cfg) {
  try { localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify(cfg)); } catch { /* ignore */ }
}

let navConfig = loadNavConfig();
let openBadgeCount = 0;

const PRIMARY_BOTTOM_TABS = new Set(['dash', 'tx', 'depot']);
const MORE_SHEET_TABS = ['import', 'invoices', 'statements', 'assets', 'co', 'co2', 'closing', 'accounts'];

function updateHeaderBackBtn() {
  const btn = $('btn-header-back');
  if (!btn) return;
  const loggedIn = !$('view-main')?.classList.contains('hidden');
  const inSubView = (currentTab === 'tx' && !!journal.returnTo) || (currentTab === 'dash' && dashboard.canGoBack()) || !PRIMARY_BOTTOM_TABS.has(currentTab);
  btn.classList.toggle('hidden', !loggedIn || !inSubView);
}

function closeMoreMenu() {
  const menu = $('tabs-more-menu');
  const btn = $('tabs-more-btn');
  if (menu) menu.classList.add('hidden');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function closeMoreSheet() {
  $('more-sheet-modal')?.classList.add('hidden');
}

function openMoreSheet() {
  const modal = $('more-sheet-modal');
  const list = $('more-sheet-list');
  if (!modal || !list) return;
  const iconSvg = (d) => `<svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  list.innerHTML = MORE_SHEET_TABS.map(id => {
    const it = NAV_BY_ID[id];
    const on = currentTab === id;
    return `
      <button type="button" data-tab="${it.id}" class="more-sheet-item flex items-center gap-2.5 p-3 rounded-2xl border text-left text-sm font-medium transition ${on ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300' : 'stash-card-interactive text-zinc-200'}">
        <span class="${on ? 'text-emerald-300' : 'text-zinc-400'}">${iconSvg(it.icon)}</span>
        <span class="truncate">${esc(it.label)}</span>
      </button>`;
  }).join('');
  list.querySelectorAll('.more-sheet-item').forEach(b => {
    b.onclick = () => {
      closeMoreSheet();
      navigateTo(b.dataset.tab);
    };
  });
  modal.classList.remove('hidden');
}

function closeCaptureHub() {
  $('capture-hub-modal')?.classList.add('hidden');
}

function openCaptureHub() {
  const modal = $('capture-hub-modal');
  const box = $('capture-hub-actions');
  if (!modal || !box) return;
  const actions = [
    {
      id: 'chat',
      title: 'Stash KI-Assistent',
      sub: 'Fragen zu Ausgaben, Innenaufträgen & Timeline (Text & Sprache)',
      icon: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
      tone: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30'
    },
    {
      id: 'manual_booking',
      title: 'Manuelle Buchung erfassen',
      sub: 'Soll/Haben-Buchung, Korrektur oder Verrechnungskonto-Ausgleich',
      icon: '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z"/>',
      tone: 'text-violet-300 bg-violet-500/15 border-violet-500/30'
    },
    {
      id: 'import',
      title: 'Kontoauszug / Gehalts-PDF importieren',
      sub: 'DKB Giro, DKB Visa, Trade Republic oder SAP-PDF',
      icon: '<path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2"/>',
      tone: 'text-emerald-400 bg-emerald-500/15 border-emerald-500/30'
    },
    {
      id: 'invoices',
      title: 'Eingangsrechnung erfassen (Foto / PDF)',
      sub: 'Gemini Vision Extraktion, Verbindlichkeit & Ausgleich',
      icon: '<path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
      tone: 'text-cyan-300 bg-cyan-500/15 border-cyan-500/30'
    },
    {
      id: 'clarify',
      title: 'Klärung 4990 bearbeiten',
      sub: openBadgeCount > 0 ? `${openBadgeCount} offene Buchung${openBadgeCount === 1 ? '' : 'en'} zuordnen` : 'Offene Bankumsätze kategorisieren',
      badge: openBadgeCount > 0 ? (openBadgeCount > 99 ? '99+' : String(openBadgeCount)) : '',
      icon: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4l2.5 2.5"/>',
      tone: 'text-amber-300 bg-amber-500/15 border-amber-500/30'
    },
    {
      id: 'detail',
      title: 'Detail-Abgleich (PayPal / Amazon / DB)',
      sub: 'Bestell- & Reise-Exporte mit 4990-Umsätzen abgleichen',
      icon: '<path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6M9 15l2 2 4-4"/>',
      tone: 'text-sky-300 bg-sky-500/15 border-sky-500/30'
    },
    {
      id: 'deposit',
      title: 'Pfand-Foto erfassen',
      sub: 'Leergutbon abfotografieren und direkt verbuchen',
      icon: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="12" cy="12" r="3"/>',
      tone: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30'
    },
    {
      id: 'reconcile',
      title: 'Umbuchungen abgleichen',
      sub: 'Gegenläufige 4990-Umsätze zwischen Konten verknüpfen',
      icon: '<path d="M7 16V4m0 0L3 8m4-4l4 4M17 8v12m0 0l4-4m-4 4l-4-4"/>',
      tone: 'text-teal-300 bg-emerald-500/15 border-emerald-500/30'
    }
  ];

  box.innerHTML = actions.map(a => `
    <button type="button" data-hub-action="${a.id}" class="w-full stash-card-interactive rounded-2xl p-3.5 flex items-center gap-3 text-left">
      <span class="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${a.tone}">
        <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${a.icon}</svg>
      </span>
      <span class="min-w-0 flex-1">
        <span class="flex items-center gap-2 text-sm font-semibold text-zinc-100">
          <span class="truncate">${esc(a.title)}</span>
          ${a.badge ? `<span class="px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[11px] leading-none font-mono tabular-nums">${esc(a.badge)}</span>` : ''}
        </span>
        <span class="block text-xs text-zinc-400 truncate mt-0.5">${esc(a.sub)}</span>
      </span>
      <svg class="w-4 h-4 text-zinc-500 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>
    </button>`).join('');

  box.querySelectorAll('[data-hub-action]').forEach(btn => {
    btn.onclick = async () => {
      const act = btn.dataset.hubAction;
      closeCaptureHub();
      if (act === 'chat') {
        chat.setVisible(true);
        chat.toggleOpen(true);
      } else if (act === 'manual_booking') {
        openManualBookingModal({
          sb,
          ledger,
          onNotify: toast,
          onSaved: async () => {
            if (typeof dashboard?.invalidate === 'function') dashboard.invalidate();
            else if (dashboard) dashboard.docs = null;
            await refreshOpenBadge?.();
            if (currentTab === 'tx') await renderTx();
            else if (currentTab === 'dash' && typeof dashboard?.render === 'function') await dashboard.render();
          }
        });
      } else if (act === 'import') {
        navigateTo('import');
      } else if (act === 'invoices') {
        navigateTo('invoices');
      } else if (act === 'clarify') {
        journal.activateClearingMode();
        navigateTo('tx');
      } else if (act === 'detail') {
        if (currentTab !== 'tx') {
          currentTab = 'tx';
          try { history.pushState({ tab: 'tx' }, '', '#tx'); } catch {}
          updateTabStates();
          updateBackToTop();
          await renderTx();
        }
        $('pp-file')?.click();
      } else if (act === 'deposit') {
        if (currentTab !== 'tx') {
          currentTab = 'tx';
          try { history.pushState({ tab: 'tx' }, '', '#tx'); } catch {}
          updateTabStates();
          updateBackToTop();
          await renderTx();
        }
        document.querySelector('[data-action="deposit"]')?.click();
      } else if (act === 'reconcile') {
        if (currentTab !== 'tx') {
          currentTab = 'tx';
          try { history.pushState({ tab: 'tx' }, '', '#tx'); } catch {}
          updateTabStates();
          updateBackToTop();
          await renderTx();
        }
        journal.reconcileTransfers().catch(e => toast('Abgleich fehlgeschlagen: ' + (e.message || e)));
      }
    };
  });
  modal.classList.remove('hidden');
}

function applyOpenBadge() {
  const badge = $('tx-open-badge');
  if (!badge) return;
  if (openBadgeCount > 0) {
    badge.textContent = openBadgeCount > 99 ? '99+' : String(openBadgeCount);
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

function updateTabStates() {
  document.body?.classList?.toggle('is-journal-tab', currentTab === 'tx');
  document.body?.classList?.toggle('is-dash-tab', currentTab === 'dash');
  updateHeaderBackBtn();
  document.querySelectorAll('#bottom-nav-inner .bottom-tab').forEach(b => {
    const on = b.dataset.tab === currentTab;
    b.className = 'bottom-tab relative flex flex-col items-center justify-center gap-0.5 py-1 text-[11px] font-medium transition-colors ' +
      (on ? 'stash-brand-text' : 'text-zinc-400 hover:text-zinc-200');
  });
  const moreBtn = $('btn-nav-more');
  if (moreBtn) {
    const moreOn = MORE_SHEET_TABS.includes(currentTab);
    moreBtn.className = 'relative flex flex-col items-center justify-center gap-0.5 py-1 text-[11px] font-medium transition-colors ' +
      (moreOn ? 'stash-brand-text' : 'text-zinc-400 hover:text-zinc-200');
  }
}

function renderNav() {
  const inner = $('bottom-nav-inner');
  if (!inner) return;
  const iconSvg = (d) => `<svg class="w-5 h-5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const tabBtn = (id) => {
    const it = NAV_BY_ID[id];
    return `
      <button type="button" data-tab="${it.id}" class="bottom-tab relative flex flex-col items-center justify-center gap-0.5 py-1 text-[11px] font-medium text-zinc-400 hover:text-zinc-200 transition-colors">
        <span class="relative inline-flex">
          ${iconSvg(it.icon)}
          ${it.id === 'tx' ? '<span id="tx-open-badge" class="hidden stash-nav-badge"></span>' : ''}
        </span>
        <span class="truncate max-w-full">${esc(it.label)}</span>
      </button>`;
  };

  inner.innerHTML = `
    ${tabBtn('dash')}
    ${tabBtn('tx')}
    <div class="flex items-center justify-center">
      <button type="button" id="btn-capture-hub" aria-label="Schnell erfassen" title="Schnell erfassen"
        class="stash-fab stash-brand-grad flex items-center justify-center transition-transform hover:scale-105 active:scale-95">
        <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
      </button>
    </div>
    ${tabBtn('depot')}
    <button type="button" id="btn-nav-more" aria-label="Weitere Bereiche" aria-haspopup="dialog"
      class="relative flex flex-col items-center justify-center gap-0.5 py-1 text-[11px] font-medium text-zinc-400 hover:text-zinc-200 transition-colors">
      <span class="relative inline-flex">
        <svg class="w-5 h-5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>
      </span>
      <span class="truncate max-w-full">Mehr</span>
    </button>`;

  inner.querySelectorAll('.bottom-tab').forEach(b => {
    b.onclick = () => {
      journal.returnTo = null;
      navigateTo(b.dataset.tab);
    };
  });
  $('btn-capture-hub')?.addEventListener('click', openCaptureHub);
  $('btn-nav-more')?.addEventListener('click', openMoreSheet);

  updateTabStates();
  applyOpenBadge();
}

function renderNavConfigList() {
  const list = $('nav-config-list');
  if (!list) return;
  const moreSet = new Set(navConfig.more);
  list.innerHTML = navConfig.order.map((id, idx) => {
    const it = NAV_BY_ID[id];
    const inMore = moreSet.has(id);
    return `
      <div class="flex items-center justify-between gap-2 py-2">
        <div class="flex items-center gap-2 min-w-0 text-sm text-zinc-200">
          <svg class="w-4 h-4 shrink-0 text-zinc-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${it.icon}</svg>
          <span class="truncate">${esc(it.label)}</span>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button type="button" data-nav-toggle="${id}" class="px-2 py-1 text-xs rounded-lg border transition ${inMore ? 'bg-zinc-800 border-zinc-700 text-zinc-300 hover:bg-zinc-700' : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/25'}">
            ${inMore ? 'Mehr' : 'Leiste'}
          </button>
          <button type="button" data-nav-up="${id}" ${idx === 0 ? 'disabled' : ''} aria-label="Nach oben" class="px-2 py-1 text-xs rounded-lg border border-zinc-800 bg-zinc-950 text-zinc-300 hover:bg-zinc-800 disabled:opacity-30 disabled:cursor-not-allowed">↑</button>
          <button type="button" data-nav-down="${id}" ${idx === navConfig.order.length - 1 ? 'disabled' : ''} aria-label="Nach unten" class="px-2 py-1 text-xs rounded-lg border border-zinc-800 bg-zinc-950 text-zinc-300 hover:bg-zinc-800 disabled:opacity-30 disabled:cursor-not-allowed">↓</button>
        </div>
      </div>`;
  }).join('');

  const applyChange = () => {
    saveNavConfig(navConfig);
    renderNav();
    renderNavConfigList();
  };
  list.querySelectorAll('[data-nav-toggle]').forEach(b => b.onclick = () => {
    const id = b.dataset.navToggle;
    const set = new Set(navConfig.more);
    if (set.has(id)) set.delete(id); else set.add(id);
    navConfig.more = navConfig.order.filter(x => set.has(x));
    applyChange();
  });
  const move = (id, dir) => {
    const i = navConfig.order.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= navConfig.order.length) return;
    [navConfig.order[i], navConfig.order[j]] = [navConfig.order[j], navConfig.order[i]];
    applyChange();
  };
  list.querySelectorAll('[data-nav-up]').forEach(b => b.onclick = () => move(b.dataset.navUp, -1));
  list.querySelectorAll('[data-nav-down]').forEach(b => b.onclick = () => move(b.dataset.navDown, 1));
}

function openNavConfigModal() {
  const modal = $('nav-config-modal');
  if (!modal) return;
  renderNavConfigList();
  modal.classList.remove('hidden');
}

function closeNavConfigModal() {
  $('nav-config-modal')?.classList.add('hidden');
}

$('nav-config-close')?.addEventListener('click', closeNavConfigModal);
$('nav-config-x')?.addEventListener('click', closeNavConfigModal);
$('nav-config-modal')?.addEventListener('click', (e) => {
  if (e.target.id === 'nav-config-modal') closeNavConfigModal();
});
$('nav-config-reset')?.addEventListener('click', () => {
  navConfig = { order: NAV_DEFAULT.order.slice(), more: NAV_DEFAULT.more.slice() };
  saveNavConfig(navConfig);
  renderNav();
  renderNavConfigList();
  toast('Navigation zurückgesetzt');
});

$('capture-hub-close')?.addEventListener('click', closeCaptureHub);
$('capture-hub-modal')?.addEventListener('click', (e) => {
  if (e.target.id === 'capture-hub-modal') closeCaptureHub();
});
$('more-sheet-close')?.addEventListener('click', closeMoreSheet);
$('more-sheet-modal')?.addEventListener('click', (e) => {
  if (e.target.id === 'more-sheet-modal') closeMoreSheet();
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('#tabs-more-wrap')) closeMoreMenu();
  if (!e.target.closest('#header-menu-wrap')) closeHeaderMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeMoreMenu(); closeHeaderMenu(); closeNavConfigModal(); closeCaptureHub(); closeMoreSheet(); }
});

renderNav();

let _openBadgeReq = 0;
async function refreshOpenBadge() {
  const badge = $('tx-open-badge');
  if (!badge || $('view-main')?.classList.contains('hidden')) return;
  const reqId = ++_openBadgeReq;
  try {
    const { count, error } = await sb.from('fin_documents')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'open');
    if (error || reqId !== _openBadgeReq) return;
    openBadgeCount = count || 0;
    applyOpenBadge();
  } catch { /* Badge ist rein informativ */ }
}

// ---------- Daten ----------
async function loadAccounts() {
  const { data, error } = await sb.from('fin_accounts').select('*').order('id');
  if (error) return toast('Konten laden fehlgeschlagen: ' + error.message);
  accounts = data || [];
  window.FinPrivacy.setAccounts(accounts);
}

async function fetchAll(buildQuery) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await buildQuery().range(from, from + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

function getPaymentAccounts() {
  const active = accounts.filter(a => a.is_active !== false);
  const summaryIds = window.FinReport.summaryAccountIds(accounts);
  const pay = active.filter(a => !summaryIds.has(String(a.id)) && a.id !== '1900' && /^(10|11|12|21)\d{2}$/.test(String(a.id)));
  return pay.length ? pay : active.filter(a => !summaryIds.has(String(a.id)));
}

// ---------- Rendering ----------
function updateBackToTop() {
  const btn = $('btn-back-to-top');
  if (!btn) return;
  const scrollY = window.scrollY || document.documentElement?.scrollTop || 0;
  btn.classList.toggle('hidden', scrollY <= 400);
}

$('btn-back-to-top')?.addEventListener('click', () => {
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
window.addEventListener('scroll', updateBackToTop, { passive: true });
updateBackToTop();

function render() {
  updateTabStates();
  updateBackToTop();
  ({ dash: renderDash, import: renderImport, invoices: renderInvoices, tx: renderTx, depot: renderDepot, assets: renderAssets, statements: renderStatements, co: renderCo, co2: renderCo2, closing: renderClosing, accounts: renderAccounts })[currentTab]();
}

// ----- Bilanz & GuV -----
async function renderStatements() {
  const root = $('tab-content');
  try {
    await statements.init(root, accounts);
  } catch (e) {
    console.error('Bilanz & GuV laden fehlgeschlagen', e);
    root.innerHTML = `<div class="${CARD} text-amber-400 text-sm">Bilanz & GuV laden fehlgeschlagen: ${esc(e.message || e)}</div>`;
  }
}

// ----- Sachwerte & Inventar -----
async function renderAssets() {
  const root = $('tab-content');
  try {
    await realAssets.init(root);
  } catch (e) {
    root.innerHTML = `<div class="${CARD} text-amber-400 text-sm">Sachwerte laden fehlgeschlagen: ${esc(e.message || e)}</div>`;
  }
}

// ----- Kontierung (Kostenstellen & Innenaufträge) -----
async function renderCo() {
  const root = $('tab-content');
  try {
    await costObjects.init(root);
  } catch (e) {
    root.innerHTML = `<div class="${CARD} text-amber-400 text-sm">Kontierung laden fehlgeschlagen: ${esc(e.message || e)}</div>`;
  }
}

// ----- CO2e-Tracking & CO-PA -----
async function renderCo2() {
  const root = $('tab-content');
  try {
    await carbonView.init(root);
  } catch (e) {
    root.innerHTML = `<div class="${CARD} text-amber-400 text-sm">CO₂e-Modul laden fehlgeschlagen: ${esc(e.message || e)}</div>`;
  }
}

// ----- Monatsabschluss-Wizard -----
let closingWizard = null;
async function renderClosing() {
  const root = $('tab-content');
  try {
    if (!closingWizard) {
      const { ClosingWizardController } = await import('./closingWizard.js?v=20261231-012');
      closingWizard = new ClosingWizardController(sb, { toast, esc, eur });
    }
    await closingWizard.init(root);
  } catch (e) {
    console.error('Monatsabschluss laden fehlgeschlagen', e);
    root.innerHTML = `<div class="${CARD} text-amber-400 text-sm">Monatsabschluss laden fehlgeschlagen: ${esc(e.message || e)}</div>`;
  }
}

// ----- Übersicht (Dashboard & Reporting) -----
async function renderDash() {
  const root = $('tab-content');
  try {
    await dashboard.init(root, accounts);
  } catch (e) {
    console.error('Dashboard laden fehlgeschlagen', e);
    root.innerHTML = `<div class="${CARD} text-amber-400 text-sm">Übersicht laden fehlgeschlagen: ${esc(e.message || e)}</div>`;
  }
}


const invoiceView = createInvoiceView({
  sb, $, esc, eur, CARD, INPUT, BTN, toast, fetchAll, getPaymentAccounts, ledger, refreshOpenBadge,
  get accounts() { return accounts; }
});
async function renderInvoices() {
  const root = $('tab-content');
  try {
    await invoiceView.mount();
  } catch (e) {
    console.error('Rechnungen laden fehlgeschlagen', e);
    root.innerHTML = `<div class="${CARD} text-amber-400 text-sm">Rechnungen laden fehlgeschlagen: ${esc(e.message || e)}</div>`;
  }
}

const importView = createImportView({
  sb, $, esc, eur, CARD, INPUT, BTN, toast, fetchAll, getPaymentAccounts, refreshOpenBadge,
  importer, ledger, diag, BANK_PROFILES, openDocumentInJournal,
  supabaseUrl: SUPABASE_URL,
  supabaseAnonKey: SUPABASE_ANON_KEY,
  get accounts() { return accounts; },
  onImportDoneTx: (filterMode = 'active') => {
    if (filterMode === 'unassigned') journal.activateClearingMode();
    else journal.filterMode = filterMode;
    navigateTo('tx');
  }
});
const { renderImport } = importView;

// ----- Buchungen (Journal & Split-Editor) -----
async function renderTx() {
  const root = $('tab-content');
  root.innerHTML = `<div class="${CARD} text-sm text-zinc-400">Lade Journal…</div>`;
  try {
    await journal.init(root);
  } catch (e) {
    console.error('Journal laden fehlgeschlagen', e);
    root.innerHTML = `<div class="${CARD} text-amber-400 text-sm">Journal laden fehlgeschlagen: ${esc(e.message || e)}</div>`;
  }
}


const accountsView = createAccountsView({
  sb, ledger, $, esc, eur, CARD, INPUT, BTN, toast, fetchAll, loadAccounts, openDocumentInJournal, onNavigate: handleReportNavigate,
  onBalanceChanged: () => { if (typeof dashboard?.invalidate === 'function') dashboard.invalidate(); },
  get accounts() { return accounts; }
});
const { renderAccounts } = accountsView;

const depotView = createDepotView({
  sb, ledger, $, esc, eur, CARD, INPUT, BTN, toast, fetchAll, openDocumentInJournal,
  supabaseUrl: SUPABASE_URL,
  supabaseAnonKey: SUPABASE_ANON_KEY,
  onBalanceChanged: () => { if (typeof dashboard?.invalidate === 'function') dashboard.invalidate(); },
  get accounts() { return accounts; }
});
const { renderDepot } = depotView;

if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    await runSwSelfHealMigration();
    await registerServiceWorker();
    checkAppVersion({ force: true });
  });
}

boot();

