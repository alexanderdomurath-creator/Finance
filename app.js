// Stash – Hauptbuch-UI & Supabase-Integration
import { LedgerService, diag } from './ledger.js?v=20261206-168';
import { BankImporter, BANK_PROFILES } from './importer.js?v=20261206-168';
import { JournalController } from './journalView.js?v=20261206-168';
import { DashboardController } from './dashboard.js?v=20261206-168';
import { CostObjectController } from './costObjects.js?v=20261206-168';
import { AssetsController } from './assetsView.js?v=20261206-168';
import { CarbonController } from './carbonView.js?v=20261206-168';
import { showDrilldown } from './drilldown.js?v=20261206-168';
import { AI_DEFAULTS, getAiConfig } from './aiSuggest.js?v=20261206-168';
import { ChatController } from './chatView.js?v=20261206-168';
import { loadUserProfile, saveTimelineSyncKeyToProfile, saveAiConfigToProfile, clearProfileLocalCache, isProfileSyncAvailable } from './profile.js?v=20261206-168';

const APP_VERSION = 'v20261206-156';

const SUPABASE_URL = 'https://odaxtofsxgzptrmwmpge.supabase.co';           // gleiches Projekt wie Fuel & Flow
const SUPABASE_ANON_KEY = 'sb_publishable_g6QltrJ_o277vLibdAx8AQ_XY74jXcq'; // publishable Key, Schutz liegt in RLS
// Der Standard-Auth-Lock (navigator.locks) kann bei installierter App + offenem Browser-Tab hängen und
// alle Abfragen blockieren. Für diese Ein-Nutzer-App reicht ein No-Op-Lock.
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { lock: async (_name, _timeout, fn) => await fn() }
});

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const CARD = 'bg-zinc-900 border border-zinc-800 rounded-xl p-4';
const INPUT = 'bg-zinc-950 border border-zinc-800 rounded px-3 py-2';
const BTN = 'bg-emerald-600 hover:bg-emerald-500 rounded px-3 py-2 text-sm text-white font-medium disabled:opacity-40 disabled:cursor-not-allowed';

function toast(msg) {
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
  t.className = `fixed z-[100] top-4 left-1/2 -translate-x-1/2 max-w-[92vw] sm:max-w-lg rounded-xl px-4 py-2.5 text-sm font-medium shadow-2xl shadow-black/70 backdrop-blur-sm border cursor-pointer ${tone}`;
  t.textContent = text;
  t.onclick = () => t.classList.add('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), isError ? 5500 : 4000);
}

const ledger = new LedgerService(sb);
const importer = new BankImporter(sb, ledger);
const journal = new JournalController(sb, ledger, toast);
const costObjects = new CostObjectController(sb, toast);
const carbonView = new CarbonController(sb, toast);
const appState = window.FinAssets.migrateAssetsState({ assets: window.FinAssets.readAssetsFromStorage() });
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

const dashboard = new DashboardController(sb, toast, (tab, navOpts) => {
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
  if (typeof navOpts === 'string') journal.filterMode = navOpts;
  else if (navOpts && typeof navOpts === 'object' && navOpts.filter) journal.filterMode = navOpts.filter;
  navigateTo(tab);
});
const chat = new ChatController(sb, toast, () => accounts);

let accounts = [];
const VALID_TABS = new Set(['dash', 'import', 'tx', 'depot', 'assets', 'co', 'co2', 'accounts']);
let currentTab = VALID_TABS.has(location.hash.slice(1)) ? location.hash.slice(1) : 'dash';
try {
  if (!history.state?.tab) history.replaceState({ tab: currentTab }, '', `#${currentTab}`);
} catch {}

function navigateTo(tab, { push = true, state = {} } = {}) {
  if (!VALID_TABS.has(tab)) return;
  const changed = tab !== currentTab;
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
  currentTab = nextTab;
  render();
});
let pendingImport = null; // { file, profileKey, bankAccountId, rows }
let coverageAccountFilter = 'all';

// ---------- Auth ----------
function closeHeaderMenu() {
  const menu = $('headerMenu');
  const btn = $('btn-header-menu');
  if (menu) menu.classList.add('hidden');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

$('btn-header-menu')?.addEventListener('click', () => {
  const menu = $('headerMenu');
  const btn = $('btn-header-menu');
  if (!menu || !btn) return;
  const opening = menu.classList.contains('hidden');
  menu.classList.toggle('hidden', !opening);
  btn.setAttribute('aria-expanded', String(opening));
});

async function boot() {
  const versionBadge = $('appVersionBadge');
  if (versionBadge) versionBadge.textContent = APP_VERSION;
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
  $('userbox').textContent = session ? session.user.email : 'Menü';
  $('header-menu-auth')?.classList.toggle('hidden', !session);
  if ($('header-menu-email')) $('header-menu-email').textContent = session ? session.user.email : '';
  closeHeaderMenu();
  if (session) {
    $('btn-logout').onclick = () => {
      closeHeaderMenu();
      clearProfileLocalCache();
      sb.auth.signOut();
    };
    await Promise.all([loadAccounts(), loadUserProfile(sb, session.user.id)]);
    chat.setVisible(true);
    render();
  } else {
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
$('btn-login').onclick = () => auth('login');
$('btn-signup').onclick = () => auth('signup');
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
  { id: 'depot', label: 'Depot', icon: '<path d="M3 17l6-6 4 4 8-8"/>' },
  { id: 'assets', label: 'Sachwerte', icon: '<path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/>' },
  { id: 'co', label: 'Kontierung', icon: '<path d="M7 7h10M7 12h6M5 4h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2z"/>' },
  { id: 'co2', label: 'CO₂e', icon: '<path d="M11 20A7 7 0 019.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>' },
  { id: 'accounts', label: 'Konten', icon: '<path d="M4 19.5A2.5 2.5 0 016.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z"/>' }
];
const NAV_BY_ID = Object.fromEntries(NAV_ITEMS.map(x => [x.id, x]));
const NAV_DEFAULT = { order: NAV_ITEMS.map(x => x.id), more: ['co', 'co2', 'accounts'] };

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

function closeMoreMenu() {
  const menu = $('tabs-more-menu');
  const btn = $('tabs-more-btn');
  if (menu) menu.classList.add('hidden');
  if (btn) btn.setAttribute('aria-expanded', 'false');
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
  const moreSet = new Set(navConfig.more);
  document.querySelectorAll('#tabs .tab').forEach(b => {
    const on = b.dataset.tab === currentTab;
    b.className = b.classList.contains('tab-more') ? (on ? MORE_ITEM_ON : MORE_ITEM_OFF) : (on ? TAB_ON : TAB_OFF);
  });
  const moreBtnEl = $('tabs-more-btn');
  if (moreBtnEl) {
    const moreOn = moreSet.has(currentTab);
    moreBtnEl.className = 'flex items-center gap-1 px-2.5 py-1.5 rounded-xl font-medium transition border ' +
      (moreOn ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 shadow-sm' : 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60');
  }
}

function renderNav() {
  const nav = $('tabs');
  if (!nav) return;
  const moreSet = new Set(navConfig.more);
  const primary = navConfig.order.filter(id => !moreSet.has(id)).map(id => NAV_BY_ID[id]);
  const more = navConfig.order.filter(id => moreSet.has(id)).map(id => NAV_BY_ID[id]);

  const iconSvg = (d) => `<svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const primaryHtml = primary.map(it => `
    <button type="button" data-tab="${it.id}" class="${TAB_OFF}">
      ${iconSvg(it.icon)}
      <span>${esc(it.label)}</span>
      ${it.id === 'tx' ? '<span id="tx-open-badge" class="hidden ml-0.5 px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[11px] leading-none font-mono"></span>' : ''}
    </button>`).join('');

  const moreHtml = more.length ? `
    <div class="relative" id="tabs-more-wrap">
      <button type="button" id="tabs-more-btn" aria-expanded="false" aria-haspopup="menu" class="flex items-center gap-1 px-2.5 py-1.5 rounded-xl font-medium transition border border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60">
        <span>Mehr</span>
        <svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8l5 5 5-5"/></svg>
      </button>
      <div id="tabs-more-menu" role="menu" class="hidden absolute left-0 mt-1.5 w-44 rounded-xl bg-zinc-900 border border-zinc-800 shadow-xl p-1 z-30">
        ${more.map(it => `
          <button type="button" data-tab="${it.id}" role="menuitem" class="${MORE_ITEM_OFF}">
            ${iconSvg(it.icon)}
            <span>${esc(it.label)}</span>
            ${it.id === 'tx' ? '<span id="tx-open-badge" class="hidden ml-auto px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[11px] leading-none font-mono"></span>' : ''}
          </button>`).join('')}
      </div>
    </div>` : '';

  nav.innerHTML = `
    <div class="inline-flex flex-wrap items-center gap-1 max-w-full p-1 rounded-2xl bg-zinc-900/90 border border-zinc-800/90 shadow-sm">
      ${primaryHtml}
      ${moreHtml}
      <button type="button" id="tabs-gear-btn" title="Navigation anpassen" aria-label="Navigation anpassen" class="p-1.5 rounded-xl text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800/60 transition">
        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>
      </button>
    </div>`;

  nav.querySelectorAll('.tab').forEach(b => b.onclick = () => {
    closeMoreMenu();
    navigateTo(b.dataset.tab);
  });

  const moreBtn = $('tabs-more-btn');
  const moreMenu = $('tabs-more-menu');
  if (moreBtn && moreMenu) {
    moreBtn.onclick = (e) => {
      e.stopPropagation();
      const opening = moreMenu.classList.contains('hidden');
      if (opening) {
        const rect = moreBtn.getBoundingClientRect();
        const alignRight = rect.left + 176 > window.innerWidth - 8;
        moreMenu.classList.toggle('right-0', alignRight);
        moreMenu.classList.toggle('left-0', !alignRight);
        moreMenu.classList.remove('hidden');
        moreBtn.setAttribute('aria-expanded', 'true');
      } else {
        closeMoreMenu();
      }
    };
  }
  const gearBtn = $('tabs-gear-btn');
  if (gearBtn) gearBtn.onclick = () => { closeMoreMenu(); openNavConfigModal(); };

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

document.addEventListener('click', (e) => {
  if (!e.target.closest('#tabs-more-wrap')) closeMoreMenu();
  if (!e.target.closest('#header-menu-wrap')) closeHeaderMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeMoreMenu(); closeHeaderMenu(); closeNavConfigModal(); }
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
function render() {
  closeMoreMenu();
  updateTabStates();
  refreshOpenBadge();
  // Dashboard-Daten verwerfen, sobald man den Tab verlässt (Import/Umbuchen ändert das Hauptbuch) → beim Zurückkehren frisch laden
  if (currentTab !== 'dash') dashboard.docs = null;
  if (currentTab !== 'tx') journal.returnTo = null;
  // Frischer Container je Render: ein noch ladender, vorheriger Tab schreibt danach nur in das abgehängte alte Element
  const old = $('tab-content');
  const fresh = old.cloneNode(false);
  old.replaceWith(fresh);
  ({ dash: renderDash, import: renderImport, tx: renderTx, depot: renderDepot, assets: renderAssets, co: renderCo, co2: renderCo2, accounts: renderAccounts })[currentTab]();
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

// ----- Import (Hauptbuch / Belege) -----
function isCsvFile(file) {
  if (!file) return false;
  const name = String(file.name || '').toLowerCase();
  return name.endsWith('.csv');
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
}

function renderImport() {
  if (!accounts.length) {
    $('tab-content').innerHTML = `<div class="${CARD} text-sm text-zinc-300">Noch keine Konten im Kontenrahmen gefunden. Prüfe den Tab „Konten“ oder das Supabase-Schema.</div>`;
    return;
  }
  const payAccounts = getPaymentAccounts();
  const profileOpts = '<option value="">Automatisch erkennen</option>' +
    Object.entries(BANK_PROFILES).map(([k, p]) => `<option value="${esc(k)}">${esc(p.label)} (${esc(p.accountId)})</option>`).join('');
  const accOpts = payAccounts.map(a => `<option value="${esc(a.id)}">${esc(a.id)} – ${esc(a.name)}</option>`).join('');

  $('tab-content').innerHTML = `
    <div class="${CARD} space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="font-medium text-zinc-100">Kontoauszug importieren</h2>
          <p class="text-xs text-zinc-400">CSV auswählen, Vorschau prüfen und transparent ins Hauptbuch buchen.</p>
        </div>
        <div class="flex flex-wrap gap-1.5 text-[11px]">
          <span class="px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300 border border-zinc-700">DKB Giro</span>
          <span class="px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300 border border-zinc-700">DKB Visa</span>
          <span class="px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300 border border-zinc-700">Trade Republic</span>
        </div>
      </div>

      <!-- CSV Dropzone -->
      <div id="imp-dropzone" class="group relative border-2 border-dashed border-zinc-700 hover:border-emerald-500/70 bg-zinc-950/60 hover:bg-zinc-950 rounded-xl p-6 text-center cursor-pointer transition">
        <input id="imp-file" type="file" accept=".csv,text/csv" class="hidden">
        <div id="imp-drop-idle" class="flex flex-col items-center gap-2">
          <div class="w-11 h-11 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 flex items-center justify-center group-hover:scale-105 transition">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 16V4m0 0l-4 4m4-4l4 4M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2"/>
            </svg>
          </div>
          <div class="text-sm font-medium text-zinc-200">
            CSV-Datei hier ablegen oder <span class="text-emerald-400 underline">durchsuchen</span>
          </div>
          <div class="text-xs text-zinc-500">
            Nur <code class="text-zinc-400">.csv</code>-Dateien · IBANs &amp; SEPA-Referenzen werden lokal vor dem Upload bereinigt
          </div>
        </div>

        <div id="imp-drop-selected" class="hidden items-center justify-between gap-3 text-left">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-10 h-10 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0 font-mono text-xs font-bold">
              CSV
            </div>
            <div class="min-w-0">
              <div id="imp-file-name" class="text-sm font-medium text-zinc-100 truncate"></div>
              <div id="imp-file-meta" class="text-xs text-zinc-400"></div>
            </div>
          </div>
          <button type="button" id="imp-file-clear" class="text-xs px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700 shrink-0">
            Andere CSV
          </button>
        </div>
      </div>

      <!-- Profil & Buchungskonto -->
      <div class="grid sm:grid-cols-2 gap-3 pt-1">
        <label class="text-xs font-medium text-zinc-400">
          <span class="flex items-center justify-between">
            <span>Bankprofil</span>
            <span id="imp-detected-badge" class="hidden text-[11px] font-normal text-emerald-400">✓ automatisch erkannt</span>
          </span>
          <select id="imp-profile" class="${INPUT} w-full mt-1 text-sm text-zinc-200">${profileOpts}</select>
        </label>
        <label class="text-xs font-medium text-zinc-400">
          <span>Buchungskonto im Hauptbuch</span>
          <select id="imp-acc" class="${INPUT} w-full mt-1 text-sm text-zinc-200">${accOpts}</select>
        </label>
      </div>
    </div>
    <div id="imp-preview" class="mt-4"></div>
    <div id="imp-coverage" class="mt-4"></div>`;

  let selectedFile = null;

  const setFileUi = (file) => {
    selectedFile = file;
    $('imp-drop-idle').classList.toggle('hidden', !!file);
    $('imp-drop-selected').classList.toggle('hidden', !file);
    $('imp-drop-selected').classList.toggle('flex', !!file);
    if (file) {
      $('imp-file-name').textContent = file.name;
      $('imp-file-meta').textContent = `${formatFileSize(file.size)} · Bereit zur Prüfung`;
    } else {
      $('imp-file').value = '';
      $('imp-detected-badge').classList.add('hidden');
      pendingImport = null;
      $('imp-preview').innerHTML = '';
    }
  };

  const acceptChosenFile = async (file) => {
    if (!file) return;
    if (!isCsvFile(file)) {
      $('imp-file').value = '';
      toast('Bitte nur Dateien mit der Endung .csv auswählen.');
      $('imp-preview').innerHTML = `<div class="${CARD} border-amber-500/40 text-amber-300 text-sm">„${esc(file.name)}“ ist keine CSV-Datei. Bitte wähle einen <code class="text-amber-200">.csv</code>-Kontoauszug aus.</div>`;
      return;
    }
    setFileUi(file);
    await handlePreviewFile(file);
  };

  const dz = $('imp-dropzone');
  dz.addEventListener('click', (e) => {
    if (e.target.closest('#imp-file-clear')) return;
    $('imp-file').click();
  });
  $('imp-file-clear').addEventListener('click', (e) => {
    e.stopPropagation();
    setFileUi(null);
  });

  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('border-emerald-500', 'bg-emerald-950/20');
  });
  dz.addEventListener('dragleave', () => {
    dz.classList.remove('border-emerald-500', 'bg-emerald-950/20');
  });
  dz.addEventListener('drop', async (e) => {
    e.preventDefault();
    dz.classList.remove('border-emerald-500', 'bg-emerald-950/20');
    const f = e.dataTransfer?.files?.[0];
    if (f) await acceptChosenFile(f);
  });

  $('imp-file').onchange = async e => {
    const f = e.target.files?.[0];
    if (f) await acceptChosenFile(f);
  };

  $('imp-profile').onchange = async () => {
    const prof = BANK_PROFILES[$('imp-profile').value];
    if (prof && [...$('imp-acc').options].some(o => o.value === prof.accountId)) {
      $('imp-acc').value = prof.accountId;
    }
    if (selectedFile) await handlePreviewFile(selectedFile);
  };

  $('imp-acc').onchange = () => {
    if (pendingImport) {
      pendingImport.bankAccountId = $('imp-acc').value;
      const badge = $('imp-target-label');
      if (badge) {
        const accObj = accounts.find(a => a.id === pendingImport.bankAccountId);
        badge.textContent = accObj ? `${accObj.id} – ${accObj.name}` : pendingImport.bankAccountId;
      }
      refreshPreviewDuplicates(pendingImport.preview.rows, pendingImport.bankAccountId);
    }
  };

  loadImportCoverage();
}

async function loadImportCoverage() {
  const box = $('imp-coverage');
  if (!box) return;
  if (!box.innerHTML.trim()) {
    box.innerHTML = `<div class="${CARD} text-xs text-zinc-400 flex items-center gap-2"><span class="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span> Prüfe importierte Zeiträume…</div>`;
  }
  try {
    const docs = await fetchAll(() =>
      sb.from('fin_documents')
        .select('id, posting_date, status, source, fin_document_items ( account_id )')
        .eq('source', 'bank_import')
        .neq('status', 'reversed')
        .order('posting_date', { ascending: false })
        .order('id')
    );
    if (!box.isConnected) return;
    const payAccounts = getPaymentAccounts();
    const cov = window.FinReport.importCoverage(docs, payAccounts.map(a => a.id));
    renderImportCoverage(box, cov, payAccounts);
  } catch (e) {
    if (!box.isConnected) return;
    box.innerHTML = `<div class="${CARD} border-amber-500/40 text-amber-300 text-xs flex items-center justify-between gap-2">
      <span>Import-Übersicht konnte nicht geladen werden: ${esc(e.message || e)}</span>
      <button type="button" id="imp-cov-retry" class="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 shrink-0">Erneut versuchen</button>
    </div>`;
    if ($('imp-cov-retry')) $('imp-cov-retry').onclick = () => loadImportCoverage();
  }
}

function renderImportCoverage(box, cov, payAccounts) {
  const isCashOnly = a => (/bargeld|wallet|kasse/i.test(String(a.name || '')) || /^12\d{2}$/.test(String(a.id))) && !(cov.accountTotals[String(a.id)] > 0);
  const importAccounts = payAccounts.filter(a => !isCashOnly(a));
  const validAccIds = new Set(importAccounts.map(a => String(a.id)));
  if (coverageAccountFilter !== 'all' && !validAccIds.has(coverageAccountFilter)) {
    coverageAccountFilter = 'all';
  }

  const accNameById = new Map(importAccounts.map(a => [String(a.id), a.name]));
  const importedAccounts = importAccounts.filter(a => (cov.accountTotals[String(a.id)] || 0) > 0);
  const unimportedAccounts = importAccounts.filter(a => (cov.accountTotals[String(a.id)] || 0) === 0);
  const now = new Date();
  const curYear = String(now.getFullYear());
  const curMonth = now.getMonth() + 1;
  const curYm = `${curYear}-${String(curMonth).padStart(2, '0')}`;
  const MONTHS_SHORT = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

  const filterPills = importAccounts.length > 1 ? `
    <div class="flex flex-wrap gap-1.5">
      <button type="button" data-cov-acc="all" class="px-2.5 py-1 rounded-lg text-xs border transition ${coverageAccountFilter === 'all' ? 'bg-emerald-600 border-emerald-500 text-white font-medium' : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:bg-zinc-800'}">
        Alle Konten <span class="opacity-75">(${cov.totalDocs.toLocaleString('de-DE')})</span>
      </button>
      ${importAccounts.map(a => {
        const cnt = cov.accountTotals[String(a.id)] || 0;
        const on = coverageAccountFilter === String(a.id);
        return `<button type="button" data-cov-acc="${esc(a.id)}" class="px-2.5 py-1 rounded-lg text-xs border transition ${on ? 'bg-emerald-600 border-emerald-500 text-white font-medium' : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:bg-zinc-800'}">
          ${esc(a.id)} · ${esc(a.name)} <span class="opacity-75">(${cnt.toLocaleString('de-DE')})</span>
        </button>`;
      }).join('')}
    </div>` : '';

  const showMultiAcc = coverageAccountFilter === 'all' && importedAccounts.length > 1;

  const yearsHtml = !cov.years.length
    ? `<div class="text-xs text-zinc-500 py-2">Noch keine Kontoauszüge importiert.</div>`
    : cov.years.map(y => {
        const expected = y === curYear ? curMonth : (y < curYear ? 12 : 0);
        let covered = 0;
        let fullMonths = 0;
        let yearTotal = 0;
        const tiles = [];

        for (let m = 1; m <= 12; m++) {
          const ym = `${y}-${String(m).padStart(2, '0')}`;
          const entry = cov.months[ym];
          const count = coverageAccountFilter === 'all'
            ? (entry?.total || 0)
            : (entry?.byAccount?.[coverageAccountFilter] || 0);
          yearTotal += count;
          const isFuture = ym > curYm;

          const presentAccs = showMultiAcc ? importedAccounts.filter(a => (entry?.byAccount?.[String(a.id)] || 0) > 0) : [];
          const missingAccs = showMultiAcc ? importedAccounts.filter(a => !(entry?.byAccount?.[String(a.id)] > 0)) : [];
          const isPartial = showMultiAcc && count > 0 && missingAccs.length > 0 && !isFuture;

          if (count > 0 && (m <= expected || expected === 0)) {
            covered++;
            if (!isPartial) fullMonths++;
          }

          let cls = 'bg-zinc-950 border-zinc-800 text-zinc-500';
          if (count > 0) {
            cls = isPartial
              ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
              : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300';
          } else if (isFuture) {
            cls = 'bg-zinc-950/40 border-zinc-900 text-zinc-700';
          }

          let tip = `${window.FinReport.monthLabel(ym)}: ${count} ${count === 1 ? 'Beleg' : 'Belege'}`;
          if (count === 0) {
            tip = `${window.FinReport.monthLabel(ym)}: ${isFuture ? 'Zukünftiger Monat' : 'Keine Importe'}`;
            if (!isFuture && showMultiAcc) tip += ` (fehlt: ${importedAccounts.map(a => `${a.id} ${a.name}`).join(', ')})`;
          } else if (coverageAccountFilter === 'all' && entry?.byAccount) {
            const parts = Object.entries(entry.byAccount)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([aid, c]) => `${aid}${accNameById.has(aid) ? ' ' + accNameById.get(aid) : ''}: ${c}`);
            if (parts.length) tip += ` (${parts.join(', ')})`;
            if (isPartial) tip += ` · Fehlt: ${missingAccs.map(a => `${a.id} ${a.name}`).join(', ')}`;
          }

          const subBadge = showMultiAcc && count > 0
            ? `<div class="text-[10px] font-mono leading-tight mt-0.5 ${isPartial ? 'text-amber-400' : 'text-emerald-400/75'}">${presentAccs.length}/${importedAccounts.length} Kto</div>`
            : '';

          tiles.push(`
            <div title="${esc(tip)}" data-ym="${esc(ym)}" data-empty="${count === 0 && !isFuture ? '1' : '0'}" class="cov-tile rounded-lg border px-1.5 py-1.5 text-center select-none ${cls}">
              <div class="text-[11px] font-medium leading-tight">${MONTHS_SHORT[m - 1]}</div>
              <div class="text-[11px] font-mono mt-0.5 leading-tight">${count > 0 ? count : '–'}</div>
              ${subBadge}
            </div>
          `);
        }

        const allDone = expected > 0 && (showMultiAcc ? fullMonths === expected : covered === expected);
        const badgeCls = allDone
          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
          : covered > 0
            ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
            : 'bg-zinc-800 text-zinc-400 border-zinc-700';
        const badgeText = showMultiAcc && expected > 0
          ? `${allDone ? '✓ ' : ''}${fullMonths}/${expected} Monate komplett`
          : expected > 0
            ? `${covered === expected ? '✓ ' : ''}${covered}/${expected} Monate`
            : `${covered}/12 Monate`;

        const accBreakdownHtml = showMultiAcc && expected > 0 ? `
          <div class="flex flex-wrap gap-1.5 pt-0.5">
            ${importedAccounts.map(a => {
              const aid = String(a.id);
              const missing = [];
              for (let m = 1; m <= expected; m++) {
                const ym = `${y}-${String(m).padStart(2, '0')}`;
                if (!(cov.months[ym]?.byAccount?.[aid] > 0)) missing.push(MONTHS_SHORT[m - 1]);
              }
              if (!missing.length) {
                return `<button type="button" data-cov-acc="${esc(aid)}" class="px-2 py-0.5 rounded-md text-[11px] border bg-emerald-500/10 border-emerald-500/25 text-emerald-300 hover:bg-emerald-500/20 transition">✓ ${esc(aid)} ${esc(a.name)}</button>`;
              }
              const detail = missing.length === expected
                ? `fehlt komplett (0/${expected})`
                : `fehlt: ${missing.join(', ')}`;
              return `<button type="button" data-cov-acc="${esc(aid)}" class="px-2 py-0.5 rounded-md text-[11px] border bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20 transition">● ${esc(aid)} ${esc(a.name)} · ${esc(detail)}</button>`;
            }).join('')}
          </div>` : '';

        return `
          <div class="bg-zinc-950/60 border border-zinc-800/80 rounded-xl p-3 space-y-2.5" data-year-total="${yearTotal}">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <span class="text-sm font-semibold text-zinc-100 font-mono">${esc(y)}</span>
                <span class="px-2 py-0.5 rounded-full text-[11px] border ${badgeCls}">${badgeText}</span>
              </div>
              <span class="text-xs text-zinc-400 font-mono">${yearTotal.toLocaleString('de-DE')} ${yearTotal === 1 ? 'Beleg' : 'Belege'}</span>
            </div>
            <div class="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-12 gap-1.5">
              ${tiles.join('')}
            </div>
            ${accBreakdownHtml}
          </div>`;
      }).join('');

  const unimportedHtml = unimportedAccounts.length ? `
    <div class="text-xs text-zinc-400 flex flex-wrap items-center gap-1.5 pt-1">
      <span class="text-zinc-500">Konten ohne Bank-Importe:</span>
      ${unimportedAccounts.map(a => `<span class="px-2 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-zinc-400">${esc(a.id)} · ${esc(a.name)}</span>`).join('')}
    </div>` : '';

  box.innerHTML = `
    <div class="${CARD} space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="font-medium text-zinc-100">Import-Vollständigkeit</h3>
          <p class="text-xs text-zinc-400">Bereits importierte Jahre &amp; Monate aus Kontoauszügen (ohne stornierte Belege)</p>
        </div>
        <button type="button" id="imp-cov-refresh" class="text-xs px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700">
          Aktualisieren
        </button>
      </div>
      ${filterPills}
      <div class="space-y-2.5">${yearsHtml}</div>
      ${unimportedHtml}
    </div>`;

  // Lücken in Jahren mit mindestens einem Import dezent hervorheben
  box.querySelectorAll('[data-year-total]').forEach(yrEl => {
    if (Number(yrEl.dataset.yearTotal) > 0) {
      yrEl.querySelectorAll('.cov-tile[data-empty="1"]').forEach(t => {
        t.className = 'cov-tile rounded-lg border px-1.5 py-1.5 text-center select-none bg-amber-500/5 border-amber-500/30 text-amber-300/75';
      });
    }
  });

  box.querySelectorAll('[data-cov-acc]').forEach(btn => {
    btn.onclick = () => {
      coverageAccountFilter = btn.dataset.covAcc;
      renderImportCoverage(box, cov, payAccounts);
    };
  });

  if ($('imp-cov-refresh')) {
    $('imp-cov-refresh').onclick = () => loadImportCoverage();
  }
}

async function handlePreviewFile(file) {
  const out = $('imp-preview');
  out.innerHTML = `<div class="${CARD} text-sm text-zinc-400 flex items-center gap-2"><span class="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span> Analysiere „${esc(file.name)}“…</div>`;
  try {
    const forced = $('imp-profile').value;
    const prev = await importer.previewCsvFile(file, forced);

    $('imp-detected-badge')?.classList.toggle('hidden', !!forced);

    if (!forced && prev.profile?.accountId && [...$('imp-acc').options].some(o => o.value === prev.profile.accountId)) {
      $('imp-acc').value = prev.profile.accountId;
    }
    const missingProfileAcc = prev.profile?.accountId && ![...$('imp-acc').options].some(o => o.value === prev.profile.accountId);

    const bankAccountId = $('imp-acc').value || prev.profile.accountId;
    pendingImport = { file, profileKey: prev.profileKey, bankAccountId, preview: prev, dedupeDone: false };

    const accObj = accounts.find(a => a.id === bankAccountId);
    const accLabel = accObj ? `${accObj.id} – ${accObj.name}` : bankAccountId;

    const dates = prev.rows.map(r => r.postingDate).filter(Boolean).sort();
    const dateSpan = dates.length ? (dates[0] === dates.at(-1) ? dates[0] : `${dates[0]} bis ${dates.at(-1)}`) : '–';
    const sumIn = prev.rows.filter(r => r.amount > 0).reduce((s, r) => s + r.amount, 0);
    const sumOut = prev.rows.filter(r => r.amount < 0).reduce((s, r) => s + r.amount, 0);
    const skippedTotal = prev.ignoredZero + prev.skippedInvalid;

    if ($('imp-file-meta')) {
      $('imp-file-meta').textContent = `${formatFileSize(file.size)} · ${prev.profile.label || prev.profileKey} · ${prev.rows.length} Umsätze`;
    }

    out.innerHTML = `
      <div class="${CARD} space-y-4">
        ${missingProfileAcc ? `<div class="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">Konto <b>${esc(prev.profile.accountId)}</b> ist noch nicht im Kontenplan angelegt. Bitte zuerst im Tab <b>Konten</b> anlegen (z. B. <code>1120</code> · <i>PayPal</i> · Klasse <code>asset</code>), sonst würde auf ${esc(accLabel)} gebucht.</div>` : ''}
        <!-- Vorschau-Kennzahlen -->
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
            <div class="text-[11px] uppercase tracking-wider text-zinc-500">Buchbare Umsätze</div>
            <div class="text-lg font-semibold text-zinc-100 mt-0.5">${prev.rows.length}</div>
            <div class="text-[11px] text-zinc-500 truncate">${esc(dateSpan)}</div>
          </div>
          <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
            <div class="text-[11px] uppercase tracking-wider text-zinc-500">Zuflüsse</div>
            <div class="text-lg font-mono font-semibold text-emerald-400 mt-0.5">+${eur(sumIn)}</div>
            <div class="text-[11px] text-zinc-500">${prev.rows.filter(r => r.amount > 0).length} Eingänge</div>
          </div>
          <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
            <div class="text-[11px] uppercase tracking-wider text-zinc-500">Abflüsse</div>
            <div class="text-lg font-mono font-semibold text-zinc-200 mt-0.5">${eur(sumOut)}</div>
            <div class="text-[11px] text-zinc-500">${prev.rows.filter(r => r.amount < 0).length} Abbuchungen</div>
          </div>
          <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
            <div class="text-[11px] uppercase tracking-wider text-zinc-500">Gefiltert</div>
            <div class="text-lg font-semibold text-zinc-300 mt-0.5">${skippedTotal}</div>
            <div class="text-[11px] text-zinc-500">${prev.ignoredZero}× 0,00 € · ${prev.skippedInvalid} vorgemerkt</div>
          </div>
        </div>

        <!-- Vorschau-Tabelle -->
        <div class="max-h-72 overflow-auto rounded-lg border border-zinc-800">
          <table class="w-full text-sm">
            <thead class="sticky top-0 bg-zinc-900/95 backdrop-blur text-xs text-zinc-400 border-b border-zinc-800">
              <tr>
                <th class="text-left py-2 px-3 font-medium">Valuta</th>
                <th class="text-left py-2 px-3 font-medium">Gegenpartei</th>
                <th class="text-left py-2 px-3 font-medium hidden sm:table-cell">Verwendungszweck</th>
                <th class="text-right py-2 px-3 font-medium">Betrag</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-zinc-800/70">
              ${prev.rows.slice(0, 150).map(t => `
                <tr class="hover:bg-zinc-800/30">
                  <td class="py-1.5 px-3 whitespace-nowrap font-mono text-xs text-zinc-400">${esc(t.postingDate)}</td>
                  <td class="py-1.5 px-3 text-zinc-200 truncate max-w-[180px] sm:max-w-[220px]">${esc(t.counterparty || '–')}</td>
                  <td class="py-1.5 px-3 text-zinc-500 text-xs truncate max-w-[260px] hidden sm:table-cell">${esc((t.purpose || '').slice(0, 80))}</td>
                  <td class="py-1.5 px-3 text-right whitespace-nowrap font-mono text-xs font-medium ${t.amount < 0 ? 'text-zinc-200' : 'text-emerald-400'}">${t.amount >= 0 ? '+' : ''}${eur(t.amount)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        ${prev.rows.length > 150 ? `<p class="text-xs text-zinc-500">Vorschau zeigt die ersten 150 von ${prev.rows.length} Umsätzen – beim Import werden alle verarbeitet.</p>` : ''}

        <div id="imp-dedupe-box"></div>

        <!-- Aktionsleiste -->
        <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div class="flex flex-wrap items-center gap-3 text-xs text-zinc-400">
            <span>Zielkonto: <b id="imp-target-label" class="text-zinc-200">${esc(accLabel)}</b> · Profil: <b class="text-zinc-200">${esc(prev.profile.label || prev.profileKey)}</b></span>
            <label class="flex items-center gap-1.5 text-zinc-400" title="Ältere Umsätze vor diesem Datum beim Import überspringen">
              <span>Ab Datum</span>
              <input type="date" id="imp-min-date" class="${INPUT} py-1 px-2 text-xs text-zinc-200">
            </label>
          </div>
          <button id="imp-go" class="${BTN} px-4 py-2.5 flex items-center gap-2" disabled>
            <span>${prev.rows.length ? 'Prüfe Dubletten…' : 'Keine Umsätze'}</span>
          </button>
        </div>
      </div>`;

    $('imp-go').onclick = runImport;
    refreshPreviewDuplicates(prev.rows, bankAccountId);
  } catch (e) {
    pendingImport = null;
    out.innerHTML = `<div class="${CARD} border-amber-500/40 text-amber-300 text-sm">${esc(e.message || e)}</div>`;
  }
}

let dedupePreviewToken = 0;
function updateImportGoButton(rows, checking = false) {
  const btn = $('imp-go');
  if (!btn) return;
  if (!rows?.length) {
    btn.disabled = true;
    btn.innerHTML = '<span>Keine Umsätze</span>';
    return;
  }
  if (checking) {
    btn.disabled = true;
    btn.innerHTML = '<span>Prüfe Dubletten…</span>';
    return;
  }
  const minDate = $('imp-min-date')?.value || '';
  const activeCount = minDate
    ? rows.filter(r => !r.postingDate || r.postingDate >= minDate).length
    : rows.length;
  btn.disabled = activeCount === 0;
  btn.innerHTML = `<span>Jetzt ${activeCount} Umsätze verbuchen</span>`;
}

async function refreshPreviewDuplicates(rows, bankAccountId) {
  const box = $('imp-dedupe-box');
  if (!box || !rows?.length) return;
  if (pendingImport) pendingImport.dedupeDone = false;
  updateImportGoButton(rows, true);
  const minDateEl = $('imp-min-date');
  if (minDateEl && !minDateEl.dataset.bound) {
    minDateEl.dataset.bound = '1';
    minDateEl.onchange = () => {
      if (pendingImport?.preview?.rows) updateImportGoButton(pendingImport.preview.rows, false);
    };
  }
  const token = ++dedupePreviewToken;
  box.innerHTML = `<div class="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2 text-xs text-zinc-400 flex items-center gap-2"><span class="inline-block w-2 h-2 rounded-full bg-amber-400 animate-pulse"></span> Prüfe auf bereits gebuchte Dubletten…</div>`;
  try {
    const res = await importer.checkPreviewDuplicates(rows, bankAccountId);
    if (token !== dedupePreviewToken) return;
    if (res.error) {
      if (pendingImport) pendingImport.dedupeDone = false;
      box.innerHTML = `<div class="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">⚠ Dubletten-Vorabprüfung fehlgeschlagen (${esc(res.error)}) – beim Verbuchen wird erneut geprüft.</div>`;
      updateImportGoButton(rows, false);
      return;
    }
    if (pendingImport) pendingImport.dedupeDone = true;
    const pot = res.potentialDuplicates || [];
    const exact = res.exactHashCount || 0;
    if (!pot.length && !exact) {
      box.innerHTML = `<div class="rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-300">✓ Keine Dubletten zu bestehenden Buchungen gefunden.</div>`;
      updateImportGoButton(rows, false);
      return;
    }
    if (!pot.length) {
      box.innerHTML = `<div class="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2 text-xs text-zinc-400">↺ <b>${exact}</b> bereits exakt gebuchte(r) Umsatz/Umsätze (Hash) werden automatisch übersprungen.</div>`;
      updateImportGoButton(rows, false);
      return;
    }
    box.innerHTML = `
      <div class="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-xs text-amber-200">
            <b>⚠ ${pot.length} potenzielle Dublette(n) erkannt</b> (gleiches Konto, Betrag ±0,01 €, Datum ±2 Tage)${exact ? ` · zusätzlich ${exact} exakte Hash-Duplikate` : ''}
          </div>
          <span class="text-[11px] text-amber-300/80">Angehakte Zeilen werden beim Import übersprungen</span>
        </div>
        <div class="max-h-48 overflow-auto divide-y divide-amber-500/20 border-t border-amber-500/20 pt-1">
          ${pot.map(m => {
            const tx = m.tx;
            const doc = m.matchedDoc;
            const docLabel = [doc.posting_date, doc.counterparty || doc.description || '–', `${doc.amount >= 0 ? '+' : ''}${eur(doc.amount)}`].join(' · ');
            return `
              <label class="flex items-start justify-between gap-2 py-1.5 text-xs cursor-pointer">
                <span class="flex items-start gap-2 min-w-0">
                  <input type="checkbox" class="imp-dup-skip mt-0.5 rounded border-amber-500/50 bg-zinc-950 text-amber-500 focus:ring-0" data-idx="${m.idx}" checked>
                  <span class="min-w-0">
                    <span class="block text-zinc-100 truncate">CSV: ${esc(tx.postingDate)} · ${esc(tx.counterparty || 'Buchung')}</span>
                    <span class="block text-[11px] text-amber-300/80 truncate">Bereits gebucht: ${esc(docLabel)}</span>
                  </span>
                </span>
                <span class="font-mono shrink-0 ${tx.amount >= 0 ? 'text-emerald-300' : 'text-zinc-200'}">${tx.amount >= 0 ? '+' : ''}${eur(tx.amount)}</span>
              </label>`;
          }).join('')}
        </div>
      </div>`;
    updateImportGoButton(rows, false);
  } catch (e) {
    if (token !== dedupePreviewToken) return;
    if (pendingImport) pendingImport.dedupeDone = false;
    box.innerHTML = `<div class="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">⚠ Dubletten-Vorabprüfung fehlgeschlagen (${esc(e?.message || e)}) – beim Verbuchen wird erneut geprüft.</div>`;
    updateImportGoButton(rows, false);
  }
}

function outcomeBadgeHtml(item) {
  switch (item.outcome) {
    case 'cleared_ember':
      return `<span class="px-2 py-0.5 rounded text-[11px] bg-sky-500/15 text-sky-300 border border-sky-500/30 shrink-0">⚡ Bon 1900</span>`;
    case 'booked_rule':
      return `<span class="px-2 py-0.5 rounded text-[11px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">✓ Konto ${esc(item.targetAccount)}</span>`;
    case 'booked_4990':
      return `<span class="px-2 py-0.5 rounded text-[11px] bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">● Klärung 4990</span>`;
    case 'duplicate':
      return `<span class="px-2 py-0.5 rounded text-[11px] bg-zinc-800 text-zinc-400 border border-zinc-700 shrink-0">↺ Duplikat</span>`;
    default:
      return `<span class="px-2 py-0.5 rounded text-[11px] bg-zinc-800 text-zinc-300 shrink-0">Gebucht</span>`;
  }
}

async function runImport() {
  const p = pendingImport;
  if (!p) return;

  const targetAcc = $('imp-acc')?.value || p.bankAccountId;
  const skipIndices = new Set(
    [...document.querySelectorAll('#imp-dedupe-box .imp-dup-skip:checked')].map(el => Number(el.dataset.idx))
  );
  const minDate = $('imp-min-date')?.value || '';
  if (minDate) {
    p.preview.rows.forEach((r, idx) => {
      if (r.postingDate && r.postingDate < minDate) skipIndices.add(idx);
    });
  }
  const total = p.preview.rows.length;
  const startedAt = performance.now();
  const recentItems = [];
  const abortCtrl = new AbortController();
  let wakeLock = null;
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}

  // Steuerelemente während des Laufs sperren
  if ($('imp-profile')) $('imp-profile').disabled = true;
  if ($('imp-acc')) $('imp-acc').disabled = true;
  if ($('imp-file-clear')) $('imp-file-clear').disabled = true;

  const out = $('imp-preview');
  out.innerHTML = `
    <div class="${CARD} space-y-4">
      <!-- Phasen-Stepper -->
      <div class="grid grid-cols-3 gap-2 text-xs">
        <div id="step-parse" class="flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">
          <span>✓</span><span class="truncate font-medium">1. CSV (${total})</span>
        </div>
        <div id="step-ember" class="flex items-center gap-2 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-300">
          <span id="step-ember-icon" class="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
          <span id="step-ember-text" class="truncate">2. Vorabgleich…</span>
        </div>
        <div id="step-book" class="flex items-center gap-2 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-500">
          <span id="step-book-icon">3.</span>
          <span id="step-book-text" class="truncate">Hauptbuch-Belege</span>
        </div>
      </div>

      <!-- Fortschrittsbalken -->
      <div>
        <div class="flex items-baseline justify-between mb-1.5">
          <div class="flex items-baseline gap-2">
            <span id="prog-pct" class="text-xl font-mono font-bold text-emerald-400">0 %</span>
            <span id="prog-count" class="text-xs font-mono text-zinc-400">0 / ${total} Belege</span>
          </div>
          <div class="flex items-center gap-3">
            <span id="prog-eta" class="text-xs text-zinc-500 font-mono">Vorbereitung…</span>
            <button type="button" id="btn-abort-import" class="text-xs px-2.5 py-1 rounded bg-zinc-800 hover:bg-red-950/60 hover:text-red-300 text-zinc-300 border border-zinc-700">
              Pausieren / Stopp
            </button>
          </div>
        </div>
        <div class="h-2.5 w-full bg-zinc-950 rounded-full overflow-hidden border border-zinc-800">
          <div id="prog-bar" class="h-full bg-gradient-to-r from-emerald-600 to-emerald-400 transition-all duration-150" style="width: 0%"></div>
        </div>
        <p id="prog-current" class="text-xs text-zinc-400 mt-2 truncate">Prüfe vorhandene Buchungen im Hauptbuch…</p>
      </div>

      <!-- Live-Zähler -->
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
          <div class="text-[11px] uppercase tracking-wider text-zinc-500">Neu gebucht</div>
          <div id="cnt-booked" class="text-lg font-mono font-semibold text-emerald-400 mt-0.5">0</div>
          <div id="cnt-booked-sub" class="text-[11px] text-zinc-500">0 Regel · 0 auf 4990</div>
        </div>
        <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
          <div class="text-[11px] uppercase tracking-wider text-zinc-500">Ember-Bons (1900)</div>
          <div id="cnt-ember" class="text-lg font-mono font-semibold text-sky-400 mt-0.5">0</div>
          <div id="cnt-ember-sub" class="text-[11px] text-zinc-500">ausgeglichen</div>
        </div>
        <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
          <div class="text-[11px] uppercase tracking-wider text-zinc-500">Duplikate</div>
          <div id="cnt-dup" class="text-lg font-mono font-semibold text-zinc-300 mt-0.5">0</div>
          <div class="text-[11px] text-zinc-500">bereits im Hauptbuch</div>
        </div>
        <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
          <div class="text-[11px] uppercase tracking-wider text-zinc-500">Ignoriert</div>
          <div class="text-lg font-mono font-semibold text-zinc-400 mt-0.5">${p.preview.ignoredZero + p.preview.skippedInvalid}</div>
          <div class="text-[11px] text-zinc-500">${p.preview.ignoredZero}× 0,00 € · ${p.preview.skippedInvalid} vorgem.</div>
        </div>
      </div>

      <!-- Live-Aktivitätsprotokoll -->
      <div class="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
        <div class="text-[11px] uppercase tracking-wider text-zinc-500 mb-2">Live-Buchungsprotokoll</div>
        <div id="prog-feed" class="space-y-1.5 text-xs text-zinc-400 font-mono">
          <div class="text-zinc-500">Warte auf erste Buchung…</div>
        </div>
      </div>

      <!-- Diagnose-Log -->
      <details id="diag-box" class="bg-zinc-950 border border-zinc-800 rounded-lg p-3" open>
        <summary class="text-[11px] uppercase tracking-wider text-zinc-500 cursor-pointer">Diagnose-Log</summary>
        <pre id="diag-log" class="mt-2 text-[10px] leading-snug text-zinc-400 font-mono whitespace-pre-wrap break-all max-h-64 overflow-y-auto"></pre>
        <button type="button" id="diag-copy" class="mt-2 text-xs px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700">Log kopieren</button>
      </details>

      <div id="prog-actions" class="hidden pt-1"></div>
    </div>`;

  // Diagnose-Log live anzeigen (neueste Einträge unten)
  const renderDiag = () => {
    const el = $('diag-log');
    if (!el) return;
    el.textContent = diag.entries.slice(-60).join('\n');
    el.scrollTop = el.scrollHeight;
  };
  diag.reset();
  diag.listeners.add(renderDiag);
  const conn = navigator.connection || {};
  diag.add(`Start: ${total} Umsätze · online=${navigator.onLine} · Netz=${conn.effectiveType || '?'} rtt=${conn.rtt ?? '?'}ms down=${conn.downlink ?? '?'}Mbit/s saveData=${conn.saveData ?? '?'}`);
  $('diag-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(diag.entries.join('\n')); toast('Log kopiert'); }
    catch { toast('Kopieren nicht möglich – Text markieren und manuell kopieren'); }
  };
  // Reiner Verbindungstest: Antwortzeit des Supabase-Servers ohne Datenbank
  (async () => {
    for (let i = 1; i <= 3; i++) {
      const t = performance.now();
      try {
        const r = await fetch(`${SUPABASE_URL}/auth/v1/health`, { headers: { apikey: SUPABASE_ANON_KEY }, cache: 'no-store' });
        diag.add(`Ping Auth-Server #${i}: HTTP ${r.status} (${Math.round(performance.now() - t)} ms)`);
      } catch (e) {
        diag.add(`Ping Auth-Server #${i}: FEHLER ${e.message || e} (${Math.round(performance.now() - t)} ms)`);
      }
    }
    // Trennt Supabase-Client (Session/Token) von Netz/Datenbank: gleiche Abfragen einmal direkt per fetch
    let token = null;
    const tS = performance.now();
    try {
      const s = await Promise.race([sb.auth.getSession(), new Promise((_, rej) => setTimeout(() => rej(new Error('Timeout 10 s')), 10000))]);
      token = s?.data?.session?.access_token || null;
      const exp = s?.data?.session?.expires_at;
      diag.add(`getSession: ${token ? 'Token da' : 'KEIN Token'}${exp ? ` · läuft in ${Math.round(exp - Date.now() / 1000)} s ab` : ''} (${Math.round(performance.now() - tS)} ms)`);
    } catch (e) {
      diag.add(`getSession: FEHLER ${e.message || e} (${Math.round(performance.now() - tS)} ms)`);
    }
    const raw = async (name, path) => {
      const t = performance.now();
      const ctrl = new AbortController();
      const killer = setTimeout(() => ctrl.abort(), 20000);
      try {
        const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
          headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token || SUPABASE_ANON_KEY}` },
          cache: 'no-store', signal: ctrl.signal
        });
        const body = await r.text();
        diag.add(`Direkt ${name}: HTTP ${r.status}, ${(body.length / 1024).toFixed(1)} KB (${Math.round(performance.now() - t)} ms)`);
      } catch (e) {
        diag.add(`Direkt ${name}: FEHLER ${e.name === 'AbortError' ? 'Timeout 20 s' : (e.message || e)} (${Math.round(performance.now() - t)} ms)`);
      } finally { clearTimeout(killer); }
    };
    await raw('fin_accounts', 'fin_accounts?select=id&limit=5');
    await raw('fin_documents (1 Zeile)', 'fin_documents?select=id&limit=1');
    await raw('fin_documents raw_hash (1000)', 'fin_documents?select=raw_hash&raw_hash=not.is.null&limit=1000');
    await raw('fin_merchants (5000)', 'fin_merchants?select=id,name,default_account_id&limit=5000');
  })();

  const unlockControls = () => {
    diag.listeners.delete(renderDiag);
    if ($('imp-profile')) $('imp-profile').disabled = false;
    if ($('imp-acc')) $('imp-acc').disabled = false;
    if ($('imp-file-clear')) $('imp-file-clear').disabled = false;
    if ($('btn-abort-import')) $('btn-abort-import').classList.add('hidden');
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  };

  $('btn-abort-import').onclick = () => {
    $('btn-abort-import').disabled = true;
    $('btn-abort-import').textContent = 'Stoppe…';
    abortCtrl.abort();
  };

  let bookingStartedAt = null;

  try {
    const stats = await importer.importCsvFile(p.file, p.profileKey, {
      bankAccountId: targetAcc,
      previewData: p.preview,
      skipIndices,
      previewDedupeDone: Boolean(p.dedupeDone),
      signal: abortCtrl.signal,
      onProgress: (ev) => {
        if ((ev.phase === 'dedupe' || ev.phase === 'ember' || ev.phase === 'retry') && ev.message && $('prog-current')) {
          $('prog-current').textContent = ev.message;
        }

        if (ev.phase === 'booking' && ev.done === 0) {
          bookingStartedAt = performance.now();
          const stEmber = $('step-ember');
          if (stEmber) {
            stEmber.className = 'flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300';
            $('step-ember-icon').className = '';
            $('step-ember-icon').textContent = '✓';
            $('step-ember-text').textContent = `2. Abgleich (${ev.stats.openEmberCandidates} Bons)`;
          }
          const stBook = $('step-book');
          if (stBook) {
            stBook.className = 'flex items-center gap-2 px-3 py-2 rounded-lg bg-zinc-900 border border-emerald-500/40 text-zinc-100';
            $('step-book-icon').className = 'inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse';
            $('step-book-icon').textContent = '';
          }
        }

        if (ev.stats) {
          if ($('cnt-booked')) $('cnt-booked').textContent = String(ev.stats.booked);
          if ($('cnt-booked-sub')) $('cnt-booked-sub').textContent = `${ev.stats.autoCategorized} Regel · ${ev.stats.unassigned4990} auf 4990`;
          if ($('cnt-ember')) $('cnt-ember').textContent = String(ev.stats.clearedEmber);
          if ($('cnt-ember-sub')) $('cnt-ember-sub').textContent = `von ${ev.stats.openEmberCandidates} offenen Bons`;
          if ($('cnt-dup')) $('cnt-dup').textContent = String(ev.stats.skippedDuplicates);
        }

        if (ev.total > 0 && typeof ev.done === 'number') {
          const pct = Math.round((ev.done / ev.total) * 100);
          if ($('prog-pct')) $('prog-pct').textContent = `${pct} %`;
          if ($('prog-count')) $('prog-count').textContent = `${ev.done} / ${ev.total} Belege`;
          if ($('prog-bar')) $('prog-bar').style.width = `${pct}%`;

          const elapsedTotal = (performance.now() - startedAt) / 1000;
          const elapsedBook = ((performance.now() - (bookingStartedAt || startedAt)) / 1000);
          if (ev.done > 0 && ev.done < ev.total && elapsedBook > 0.3) {
            const remSec = Math.max(1, Math.round(((ev.total - ev.done) / ev.done) * elapsedBook));
            if ($('prog-eta')) $('prog-eta').textContent = `~${remSec} s verbleibend`;
          } else if (ev.done === ev.total) {
            if ($('prog-eta')) $('prog-eta').textContent = `Fertig in ${elapsedTotal.toFixed(1).replace('.', ',')} s`;
          }
        }

        if (ev.item) {
          if ($('prog-current')) {
            $('prog-current').textContent = `Verarbeite #${ev.item.index}: ${ev.item.postingDate} · ${ev.item.counterparty} (${eur(ev.item.amount)})`;
          }
          // Im Live-Feed echte Buchungen bevorzugen (oder Duplikate nur zeigen, solange noch nichts Neues kam)
          if (ev.item.outcome !== 'duplicate' || recentItems.length < 3) {
            recentItems.unshift(ev.item);
            if (recentItems.length > 6) recentItems.pop();
            if ($('prog-feed')) {
              $('prog-feed').innerHTML = recentItems.map(it => `
                <div class="flex items-center justify-between gap-2 py-1 border-t border-zinc-900 first:border-t-0">
                  <div class="flex items-center gap-2 min-w-0">
                    ${outcomeBadgeHtml(it)}
                    <span class="text-zinc-500 shrink-0">${esc(it.postingDate)}</span>
                    <span class="text-zinc-200 truncate font-sans">${esc(it.counterparty)}</span>
                  </div>
                  <span class="shrink-0 ${it.amount < 0 ? 'text-zinc-300' : 'text-emerald-400'}">${it.amount >= 0 ? '+' : ''}${eur(it.amount)}</span>
                </div>
              `).join('');
            }
          }
        }
      }
    });

    // Schritt 3 Status setzen
    const stBook = $('step-book');
    if (stBook) {
      stBook.className = stats.aborted
        ? 'flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-300'
        : 'flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300';
      $('step-book-icon').className = '';
      $('step-book-icon').textContent = stats.aborted ? '⏸' : '✓';
      $('step-book-text').textContent = stats.aborted ? '3. Pausiert' : '3. Verbucht';
    }
    if ($('prog-current')) {
      $('prog-current').innerHTML = stats.aborted
        ? `<span class="text-amber-300 font-medium">⏸ Vorgang angehalten – bereits gebuchte Belege sind gespeichert. Ein erneuter Import setzt nahtlos beim Rest fort.</span>`
        : `<span class="text-emerald-400 font-medium">✓ Verbuchung vollständig abgeschlossen.</span>`;
    }

    if (!stats.aborted) pendingImport = null;
    unlockControls();
    loadImportCoverage();

    const act = $('prog-actions');
    if (act) {
      act.classList.remove('hidden');
      act.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800">
          <div class="flex flex-wrap gap-2">
            ${stats.aborted ? `<button id="btn-resume-import" class="${BTN}">Restliche Umsätze weiterbuchen</button>` : ''}
            <button id="btn-goto-journal" class="${stats.aborted ? 'px-3 py-2 text-sm rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200' : BTN}">Zum Buchungsjournal →</button>
            ${stats.unassigned4990 > 0 ? `<button id="btn-goto-4990" class="bg-amber-600 hover:bg-amber-500 rounded px-3 py-2 text-sm text-white font-medium">${stats.unassigned4990} offene Belege (4990) klären →</button>` : ''}
          </div>
          <button id="btn-import-more" class="px-3 py-2 text-sm rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Weitere CSV importieren</button>
        </div>`;

      if ($('btn-resume-import')) $('btn-resume-import').onclick = () => runImport();
      $('btn-goto-journal').onclick = () => {
        journal.filterMode = 'active';
        currentTab = 'tx';
        render();
      };
      if ($('btn-goto-4990')) {
        $('btn-goto-4990').onclick = () => {
          journal.filterMode = 'unassigned';
          currentTab = 'tx';
          render();
        };
      }
      $('btn-import-more').onclick = () => renderImport();
    }
  } catch (e) {
    console.error('Import fehlgeschlagen', e);
    unlockControls();
    if ($('prog-current')) {
      $('prog-current').className = 'text-xs text-amber-400 mt-2';
      $('prog-current').textContent = 'Import abgebrochen: ' + (e.message || e) + (e.details ? ' – ' + e.details : '');
    }
    toast('Import fehlgeschlagen: ' + (e.message || e));
  }
}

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

// ----- Depot -----
async function renderDepot() {
  const root = $('tab-content');
  root.innerHTML = `<div class="${CARD} text-sm text-zinc-400">Lade Depot…</div>`;
  try {
    const [events, inst, prices] = await Promise.all([
      fetchAll(() => sb.from('fin_depot_events').select('id,account_id,isin,event_date,kind,quantity,amount')),
      fetchAll(() => sb.from('fin_instruments').select('*')),
      fetchAll(() => sb.from('fin_prices').select('*').order('price_date', { ascending: false }))
    ]);
    const unpaired = events.filter(e => e.kind.startsWith('transfer_'));
    const dpairs = window.FinParse ? window.FinParse.pairDepotTransfers(unpaired) : [];
    const name = isin => (inst.find(i => i.isin === isin) || {}).name || isin;
    const latest = {};
    prices.forEach(p => { if (!latest[p.isin]) latest[p.isin] = p; });
    const byIsin = {};
    events.forEach(e => {
      const h = byIsin[e.isin] ||= { qty: 0, invested: 0 };
      h.qty += +e.quantity;
      if (e.kind === 'buy') h.invested -= +e.amount;
    });
    const rows = Object.entries(byIsin).filter(([, h]) => Math.abs(h.qty) > 1e-6);
    const total = rows.reduce((s, [isin, h]) => s + (latest[isin] ? h.qty * +latest[isin].price : 0), 0);
    root.innerHTML = `<div class="${CARD}">
      <div class="flex justify-between mb-3"><h2 class="font-medium">Bestände (alle Depots)</h2><span class="text-sm text-zinc-400">Marktwert: <b class="text-zinc-200">${eur(total)}</b></span></div>
      <table class="w-full text-sm"><tr class="text-zinc-500 text-left"><th>Wertpapier</th><th class="text-right">Stück</th><th class="text-right">Investiert</th><th class="text-right">Kurs (€)</th></tr>
      ${rows.map(([isin, h]) => `<tr class="border-t border-zinc-800"><td class="py-1">${esc(name(isin))}<div class="text-xs text-zinc-500">${esc(isin)}</div></td><td class="text-right">${h.qty.toFixed(4)}</td><td class="text-right">${eur(h.invested)}</td>
        <td class="text-right"><input data-price="${esc(isin)}" value="${latest[isin] ? latest[isin].price : ''}" placeholder="Kurs" class="${INPUT} w-24 text-right py-1"></td></tr>`).join('') || '<tr><td colspan="4" class="text-zinc-500 py-2">Keine Bestände vorhanden.</td></tr>'}</table>
      <p class="text-xs text-zinc-500 mt-3">${dpairs.length} Depotübertrag(e) erkannt. Kurse werden manuell gepflegt.</p></div>`;
    document.querySelectorAll('[data-price]').forEach(inp => inp.onchange = async () => {
      const price = window.FinParse ? window.FinParse.parseNumber(inp.value) : parseFloat(String(inp.value).replace(',', '.'));
      if (isNaN(price)) return;
      const { error } = await sb.from('fin_prices').upsert({ isin: inp.dataset.price, price_date: new Date().toISOString().slice(0, 10), price }, { onConflict: 'user_id,isin,price_date' });
      toast(error ? error.message : 'Kurs gespeichert');
      if (!error) renderDepot();
    });
  } catch (e) {
    const msg = String(e.message || e);
    if (/does not exist|schema cache/i.test(msg)) {
      root.innerHTML = `<div class="${CARD} text-sm text-zinc-400">Depot-Tabellen (<code class="text-zinc-300">fin_depot_events</code>) sind im aktuellen Hauptbuch-Schema nicht aktiv.</div>`;
    } else {
      root.innerHTML = `<div class="${CARD} text-amber-400 text-sm">${esc(msg)}</div>`;
    }
  }
}

// ----- Kostenarten (Kontenrahmen nach Art der Ausgabe) & Deckungsbeitrag -----
// Hierarchie = Art der Ausgabe (parent_id auf bestehende Gruppen 4300/4400/4500 bzw. neue 4600/4700).
// Die DB-Stufe ist eine reine Auswertungsdimension (DB_BY_ACCOUNT in report.js), keine Hierarchie.
// Lebensmittel = vorhandenes 4100, Lohn = vorhandenes 3000, Sparen = Umbuchung (kein Aufwand).
// Urlaub kommt später als Innenauftrag, nicht als Konto.
const KOSTENARTEN = [
  { id: '1400', name: 'Sachanlagen', parent: null, cls: 'asset' },
  { id: '1410', name: 'Fahrräder & Fahrzeuge', parent: '1400', cls: 'asset' },
  { id: '1420', name: 'Elektronik & Geräte', parent: '1400', cls: 'asset' },
  { id: '1430', name: 'Möbel & Einrichtung', parent: '1400', cls: 'asset' },
  { id: '1490', name: 'Sonstige Sachanlagen', parent: '1400', cls: 'asset' },
  { id: '4600', name: 'Persönliches & Familie', parent: null },
  { id: '4700', name: 'Versicherungen', parent: null },
  { id: '4800', name: 'Abschreibungen', parent: null },
  { id: '4310', name: 'Miete', parent: '4300' },
  { id: '4320', name: 'Strom/Gas', parent: '4300' },
  { id: '4330', name: 'Handy/Internet', parent: '4300' },
  { id: '4340', name: 'GEZ', parent: '4300' },
  { id: '4350', name: 'Wohnung', parent: '4300' },
  { id: '4410', name: 'Auto', parent: '4400' },
  { id: '4420', name: 'Transport', parent: '4400' },
  { id: '4430', name: 'Unterkunft / Hotels', parent: '4400' },
  { id: '4510', name: 'Essen', parent: '4500' },
  { id: '4520', name: 'Feiern', parent: '4500' },
  { id: '4540', name: 'Sport', parent: '4500' },
  { id: '4550', name: 'Vape', parent: '4500' },
  { id: '4560', name: 'Alkohol', parent: '4500' },
  { id: '4570', name: 'Events/Tickets', parent: '4500' },
  { id: '4610', name: 'Shopping', parent: '4600' },
  { id: '4620', name: 'Abos', parent: '4600' },
  { id: '4630', name: 'Gesundheit', parent: '4600' },
  { id: '4640', name: 'Lily & Marli', parent: '4600' },
  { id: '4650', name: 'Spenden', parent: '4600' },
  { id: '4690', name: 'Sonstiges', parent: '4600' },
  { id: '4710', name: 'Versicherungen', parent: '4700' }
];

async function seedKostenarten() {
  const have = new Set(accounts.map(a => String(a.id)));
  const rows = KOSTENARTEN.filter(k => !have.has(k.id))
    .map(k => ({ id: k.id, name: k.name, account_class: k.cls || 'expense', parent_id: k.parent, is_active: true }));
  if (!rows.length) return toast('Alle Standardkonten sind bereits angelegt.');
  // Eltern vor Kindern (1400 und 4600/4700 stehen vorn)
  const { error } = await sb.from('fin_accounts').insert(rows);
  if (error) throw error;
  await loadAccounts();
  renderAccounts();
  toast(`${rows.length} Konten angelegt`);
}

// ----- Kontenrahmen (fin_accounts & Salden) -----
async function renderAccounts() {
  const root = $('tab-content');
  root.innerHTML = `<div class="${CARD} text-sm text-zinc-400">Lade Kontenrahmen & Salden…</div>`;

  const balances = new Map(); // Soll − Haben (Beträge sind vorzeichenbehaftet: + Soll, − Haben)
  const debits = new Map();
  const credits = new Map();
  try {
    const docs = await fetchAll(() =>
      sb.from('fin_documents')
        .select('id, status, fin_document_items ( account_id, amount )')
        .neq('status', 'reversed')
    );
    for (const d of docs) {
      for (const it of (d.fin_document_items || [])) {
        const amt = Number(it.amount || 0);
        balances.set(it.account_id, (balances.get(it.account_id) || 0) + amt);
        const side = amt >= 0 ? debits : credits;
        side.set(it.account_id, (side.get(it.account_id) || 0) + Math.abs(amt));
      }
    }
  } catch (e) {
    console.warn('Salden konnten nicht berechnet werden:', e);
  }

  // Sammelkonten (z. B. 1000) zeigen die Summe ihrer Unterkonten (rekursiv) plus eigene Buchungen
  const childrenOf = new Map();
  for (const a of accounts) {
    if (a.parent_id) {
      if (!childrenOf.has(a.parent_id)) childrenOf.set(a.parent_id, []);
      childrenOf.get(a.parent_id).push(a.id);
    }
  }
  const rolled = new Map(), rolledDr = new Map(), rolledCr = new Map();
  const rollup = (id, seen = new Set()) => {
    if (rolled.has(id)) return;
    if (seen.has(id)) return; // Zyklusschutz
    seen.add(id);
    let net = balances.get(id) || 0, dr = debits.get(id) || 0, cr = credits.get(id) || 0;
    for (const c of (childrenOf.get(id) || [])) {
      rollup(c, seen);
      net += rolled.get(c) || 0; dr += rolledDr.get(c) || 0; cr += rolledCr.get(c) || 0;
    }
    rolled.set(id, net); rolledDr.set(id, dr); rolledCr.set(id, cr);
  };
  accounts.forEach(a => rollup(a.id));
  // Anzeige-Saldo in natürlicher Richtung: Aktiva/Aufwand = Soll − Haben, Passiva/Eigenkapital/Ertrag = Haben − Soll
  const creditNature = a => ['liability', 'equity', 'income'].includes(window.FinReport.classify(a));
  const CLS_LABEL = { asset: 'Aktiva', liability: 'Passiva', equity: 'Eigenkapital', income: 'Ertrag', expense: 'Aufwand', other: 'Sonstige' };

  const existingClasses = [...new Set(accounts.map(a => a.account_class).filter(Boolean))];
  const classList = existingClasses.length ? existingClasses : ['asset', 'liability', 'equity', 'income', 'expense'];
  const classOpts = classList.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  const parentOpts = '<option value="">(kein Oberkonto)</option>' +
    accounts.map(a => `<option value="${esc(a.id)}">${esc(a.id)} – ${esc(a.name)}</option>`).join('');

  const haveIds = new Set(accounts.map(a => String(a.id)));
  const missingKostenarten = KOSTENARTEN.filter(k => !haveIds.has(k.id));
  const seedSample = missingKostenarten.slice(0, 3).map(k => `${esc(k.id)} ${esc(k.name)}`).join(', ');
  const seedMore = missingKostenarten.length > 3 ? ' …' : '';
  const seedCountLabel = missingKostenarten.length === 1
    ? '1 fehlendes Standardkonto'
    : `${missingKostenarten.length} fehlende Standardkonten`;
  const seedBtnLabel = missingKostenarten.length === 1
    ? '1 Konto ergänzen'
    : `${missingKostenarten.length} Konten ergänzen`;
  const seedCardHtml = missingKostenarten.length ? `
    <div class="${CARD} mb-4">
      <div class="flex justify-between items-center gap-3">
        <div>
          <h2 class="font-medium">Standard-Kontenrahmen</h2>
          <p class="text-xs text-zinc-500">Legt ${seedCountLabel} an (z. B. ${seedSample}${seedMore}). Vorhandene Nummern werden übersprungen.</p>
        </div>
        <button id="acc-seed" class="${BTN}">${seedBtnLabel}</button>
      </div>
    </div>` : '';

  root.innerHTML = `${seedCardHtml}

    <div class="${CARD} mb-4">
      <h2 class="font-medium mb-3">Neues Konto im Kontenrahmen</h2>
      <div class="grid sm:grid-cols-5 gap-2">
        <input id="acc-id" placeholder="Nr. (z. B. 4350)" class="${INPUT} font-mono text-sm">
        <input id="acc-name" placeholder="Bezeichnung" autocomplete="off" class="${INPUT} sm:col-span-2 text-sm">
        <select id="acc-class" class="${INPUT} text-sm">${classOpts}</select>
        <select id="acc-parent" class="${INPUT} text-sm">${parentOpts}</select>
      </div>
      <div class="mt-2 flex justify-between items-center">
        <span class="text-xs text-zinc-500">Kontonummern folgen dem Kontenrahmen (1xxx Aktiva/Bank, 2xxx Passiva/Karte, 3xxx Ertrag, 4xxx Aufwand).</span>
        <button id="acc-add" class="${BTN}">Konto anlegen</button>
      </div>
    </div>

    <div class="${CARD}">
      <div class="flex justify-between items-center mb-3">
        <h2 class="font-medium">Kontenrahmen (${accounts.length})</h2>
        <span class="text-xs text-zinc-500">Aus aktiven Belegen, Oberkonten inkl. Unterkonten · Saldo in natürlicher Richtung (Aktiva/Aufwand: Soll − Haben, Passiva/Eigenkapital/Ertrag: Haben − Soll)</span>
      </div>
      <div class="overflow-auto">
        <table class="w-full text-sm">
          <tr class="text-left text-xs text-zinc-500">
            <th class="pb-2 pr-3">Konto</th>
            <th class="pb-2 pr-3">Bezeichnung</th>
            <th class="pb-2 pr-3">Klasse</th>
            <th class="pb-2 pr-3 text-right">Soll</th>
            <th class="pb-2 pr-3 text-right">Haben</th>
            <th class="pb-2 pr-3 text-right">Saldo</th>
            <th class="pb-2 text-right">Aktion</th>
          </tr>
          ${accounts.map(a => {
            const net = rolled.get(a.id) || 0;
            const bal = creditNature(a) ? -net : net;
            const dr = rolledDr.get(a.id) || 0, cr = rolledCr.get(a.id) || 0;
            const amtCell = v => `<td class="py-2 pr-3 text-right font-mono ${v < 0.005 ? 'text-zinc-600' : 'text-zinc-400'}">${eur(v)}</td>`;
            const active = a.is_active !== false;
            return `<tr class="border-t border-zinc-800 ${active ? '' : 'opacity-45'}">
              <td class="py-2 pr-3 font-mono text-xs"><button data-drill-acc="${esc(a.id)}" class="text-zinc-300 underline decoration-dotted hover:text-emerald-400" title="Belege anzeigen">${esc(a.id)}</button></td>
              <td class="py-2 pr-3">${esc(a.name)}${a.parent_id ? ` <span class="text-xs text-zinc-500">(↳ ${esc(a.parent_id)})</span>` : ''}${childrenOf.has(a.id) ? ` <span class="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400">Sammelkonto</span>` : ''}</td>
              <td class="py-2 pr-3 text-xs text-zinc-400">${esc(CLS_LABEL[window.FinReport.classify(a)] || a.account_class || '')}</td>
              ${amtCell(dr)}${amtCell(cr)}
              <td class="py-2 pr-3 text-right font-mono ${Math.abs(bal) < 0.005 ? 'text-zinc-500' : bal > 0 ? 'text-emerald-400' : 'text-red-400'}">${eur(bal)}</td>
              <td class="py-2 text-right whitespace-nowrap space-x-2">
                <button data-edit-acc="${esc(a.id)}" class="text-xs underline text-zinc-400 hover:text-emerald-400">bearbeiten</button>
                <button data-toggle-acc="${esc(a.id)}" class="text-xs underline text-zinc-400 hover:text-zinc-200">
                  ${active ? 'aktiv' : 'inaktiv'}
                </button>
              </td>
            </tr>`;
          }).join('') || '<tr><td colspan="7" class="text-zinc-500 py-3">Keine Konten vorhanden.</td></tr>'}
        </table>
      </div>
    </div>`;

  const aiCfg = getAiConfig();
  const profileSynced = isProfileSyncAvailable();
  const storageHint = profileSynced
    ? 'Wird zentral in deinem Supabase-Profil (<code class="text-zinc-300">user_profiles</code>) gespeichert.'
    : 'Tabelle <code class="text-zinc-300">user_profiles</code> nicht gefunden – aktuell nur lokal (<code class="text-zinc-300">localStorage</code>) gespeichert.';
  root.insertAdjacentHTML('beforeend', `
    <div class="mt-4 bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-sm font-medium text-white">KI-Vorschläge (eigener API-Key)</h3>
          <p class="text-xs text-zinc-400">Optionaler Fallback für 4990-Klärfälle &amp; Stash-Chat. ${storageHint}</p>
        </div>
        <span id="ai-status" class="text-xs ${aiCfg.apiKey ? 'text-emerald-400' : 'text-zinc-500'}">${aiCfg.apiKey ? 'Aktiv' : 'Nicht konfiguriert'}</span>
      </div>
      <div class="grid grid-cols-12 gap-2 text-xs">
        <select id="ai-provider" class="col-span-12 sm:col-span-3 bg-zinc-950 border border-zinc-800 rounded px-2.5 py-2 text-zinc-200">
          <option value="gemini" ${aiCfg.provider === 'gemini' ? 'selected' : ''}>Google Gemini</option>
          <option value="openai" ${aiCfg.provider === 'openai' ? 'selected' : ''}>OpenAI</option>
        </select>
        <input id="ai-model" type="text" value="${esc(aiCfg.model)}" placeholder="Modell (z. B. gemini-3.5-flash-lite)" class="col-span-12 sm:col-span-4 bg-zinc-950 border border-zinc-800 rounded px-2.5 py-2 text-zinc-200 font-mono">
        <input id="ai-key" type="text" value="${esc(aiCfg.apiKey)}" placeholder="API-Key einfügen…" autocomplete="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" style="-webkit-text-security:disc" class="col-span-12 sm:col-span-5 bg-zinc-950 border border-zinc-800 rounded px-2.5 py-2 text-zinc-200 font-mono">
      </div>
      <div class="flex justify-end gap-2">
        ${aiCfg.apiKey ? '<button id="ai-clear" type="button" class="px-3 py-1.5 text-xs rounded border border-zinc-700 hover:bg-zinc-800 text-zinc-300">Key entfernen</button>' : ''}
        <button id="ai-save" type="button" class="px-3 py-1.5 text-xs rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium">${profileSynced ? 'Im Profil speichern' : 'Lokal speichern'}</button>
      </div>
    </div>`);

  $('ai-provider').onchange = () => {
    const prov = $('ai-provider').value;
    $('ai-model').value = AI_DEFAULTS[prov]?.model || '';
  };
  $('ai-save').onclick = async () => {
    const btn = $('ai-save');
    btn.disabled = true;
    try {
      const res = await saveAiConfigToProfile(sb, {
        provider: $('ai-provider').value,
        model: $('ai-model').value,
        apiKey: $('ai-key').value
      });
      chat.renderSettings();
      const where = res.synced ? 'im Profil' : 'lokal';
      toast(res.config.apiKey ? `KI-Key ${where} gespeichert (${AI_DEFAULTS[res.config.provider].label})` : `KI-Key ${res.synced ? 'aus dem Profil' : 'lokal'} entfernt`);
      renderAccounts();
    } catch (e) {
      toast('KI-Key speichern fehlgeschlagen: ' + (e.message || e));
      btn.disabled = false;
    }
  };
  if ($('ai-clear')) {
    $('ai-clear').onclick = async () => {
      const btn = $('ai-clear');
      btn.disabled = true;
      try {
        const res = await saveAiConfigToProfile(sb, {
          provider: $('ai-provider').value,
          model: $('ai-model').value,
          apiKey: ''
        });
        chat.renderSettings();
        toast(res.synced ? 'KI-Key aus dem Profil entfernt' : 'KI-Key aus diesem Browser entfernt');
        renderAccounts();
      } catch (e) {
        toast('KI-Key entfernen fehlgeschlagen: ' + (e.message || e));
        btn.disabled = false;
      }
    };
  }

  const syncKey = window.FinTimeline?.getTimelineSyncKey() || '';
  root.insertAdjacentHTML('beforeend', `
    <div class="mt-4 bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-sm font-medium text-white">Timeline-Sync (Ember / Stash-Chat)</h3>
          <p class="text-xs text-zinc-400">Verbindet den Stash-Chat mit <code class="text-zinc-300">public.timeline_visits</code> über deinen <code class="text-zinc-300">sync_key</code>. ${storageHint}</p>
        </div>
        <span class="text-xs ${syncKey ? 'text-emerald-400' : 'text-zinc-500'}">${syncKey ? 'Aktiv' : 'Nicht konfiguriert'}</span>
      </div>
      <div class="flex flex-wrap gap-2 text-xs">
        <input id="acc-sync-key" type="text" value="${esc(syncKey)}" placeholder="sync_key aus Ember einfügen…" autocomplete="off" class="flex-1 min-w-[14rem] bg-zinc-950 border border-zinc-800 rounded px-2.5 py-2 text-zinc-200 font-mono">
        ${syncKey ? '<button id="acc-sync-clear" type="button" class="px-3 py-1.5 rounded border border-zinc-700 hover:bg-zinc-800 text-zinc-300">Entfernen</button>' : ''}
        <button id="acc-sync-save" type="button" class="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium">${profileSynced ? 'Im Profil speichern' : 'Lokal speichern'}</button>
      </div>
    </div>`);

  $('acc-sync-save').onclick = async () => {
    const btn = $('acc-sync-save');
    btn.disabled = true;
    try {
      const res = await saveTimelineSyncKeyToProfile(sb, $('acc-sync-key').value);
      chat.renderSettings();
      const where = res.synced ? 'im Profil' : 'lokal';
      toast(res.value ? `Timeline sync_key ${where} gespeichert` : `Timeline sync_key ${res.synced ? 'aus dem Profil' : 'lokal'} entfernt`);
      renderAccounts();
    } catch (e) {
      toast('Timeline sync_key speichern fehlgeschlagen: ' + (e.message || e));
      btn.disabled = false;
    }
  };
  if ($('acc-sync-clear')) {
    $('acc-sync-clear').onclick = async () => {
      const btn = $('acc-sync-clear');
      btn.disabled = true;
      try {
        const res = await saveTimelineSyncKeyToProfile(sb, '');
        chat.renderSettings();
        toast(res.synced ? 'Timeline sync_key aus dem Profil entfernt' : 'Timeline sync_key aus diesem Browser entfernt');
        renderAccounts();
      } catch (e) {
        toast('Timeline sync_key entfernen fehlgeschlagen: ' + (e.message || e));
        btn.disabled = false;
      }
    };
  }

  if ($('acc-seed')) {
    $('acc-seed').onclick = async () => {
      $('acc-seed').disabled = true;
      try { await seedKostenarten(); }
      catch (e) { toast('Kostenarten anlegen fehlgeschlagen: ' + (e.message || e)); if ($('acc-seed')) $('acc-seed').disabled = false; }
    };
  }

  $('acc-add').onclick = async () => {
    const id = $('acc-id').value.trim();
    const name = $('acc-name').value.trim();
    if (!id || !name) return toast('Bitte Kontonummer und Bezeichnung eingeben.');
    $('acc-add').disabled = true;
    try {
      const payload = {
        id,
        name,
        account_class: $('acc-class').value,
        parent_id: $('acc-parent').value || null,
        is_active: true
      };
      const { error } = await sb.from('fin_accounts').insert(payload);
      if (error) throw error;
      await loadAccounts();
      renderAccounts();
      toast(`Konto ${id} „${name}“ angelegt`);
    } catch (e) {
      toast('Konto anlegen fehlgeschlagen: ' + (e.message || e));
      if ($('acc-add')) $('acc-add').disabled = false;
    }
  };

  document.querySelectorAll('[data-drill-acc]').forEach(btn => {
    btn.onclick = () => {
      const acc = accounts.find(x => String(x.id) === btn.dataset.drillAcc);
      if (!acc) return;
      const ids = [], stack = [acc.id], seen = new Set();
      while (stack.length) { const id = stack.pop(); if (seen.has(id)) continue; seen.add(id); ids.push(id); stack.push(...(childrenOf.get(id) || [])); }
      showDrilldown(sb, {
        title: `${acc.id} – ${acc.name}`,
        subtitle: ids.length > 1 ? `Belegpositionen inkl. ${ids.length - 1} Unterkonto/-konten · Saldo ${eur(creditNature(acc) ? -(rolled.get(acc.id) || 0) : (rolled.get(acc.id) || 0))}` : `Belegpositionen · Saldo ${eur(creditNature(acc) ? -(rolled.get(acc.id) || 0) : (rolled.get(acc.id) || 0))}`,
        accountIds: ids, accounts: window.FinReport.accountMap(accounts), creditNature: creditNature(acc),
        onSelectDoc: (docId) => openDocumentInJournal(docId)
      }).catch(e => toast('Drilldown fehlgeschlagen: ' + (e.message || e)));
    };
  });

  document.querySelectorAll('[data-edit-acc]').forEach(btn => {
    btn.onclick = () => {
      const acc = accounts.find(x => String(x.id) === btn.dataset.editAcc);
      if (!acc) return;
      const existing = root.querySelector('[data-edit-row]');
      const wasSame = existing && existing.dataset.editRow === String(acc.id);
      if (existing) existing.remove();
      if (wasSame) return;

      const editClassOpts = classList.map(c =>
        `<option value="${esc(c)}" ${c === acc.account_class ? 'selected' : ''}>${esc(c)}</option>`
      ).join('');
      const editParentOpts = '<option value="">(kein Oberkonto)</option>' +
        accounts.filter(x => x.id !== acc.id).map(x =>
          `<option value="${esc(x.id)}" ${x.id === acc.parent_id ? 'selected' : ''}>${esc(x.id)} – ${esc(x.name)}</option>`
        ).join('');

      const tr = btn.closest('tr');
      tr.insertAdjacentHTML('afterend', `
        <tr data-edit-row="${esc(acc.id)}" class="border-t border-zinc-800 bg-zinc-950/70">
          <td colspan="7" class="py-2.5 px-2">
            <div class="grid sm:grid-cols-12 gap-2 items-center">
              <input data-edit-name type="text" value="${esc(acc.name)}" placeholder="Bezeichnung" autocomplete="off" class="${INPUT} text-sm sm:col-span-5">
              <select data-edit-class class="${INPUT} text-sm sm:col-span-2">${editClassOpts}</select>
              <select data-edit-parent class="${INPUT} text-sm sm:col-span-3">${editParentOpts}</select>
              <div class="sm:col-span-2 flex justify-end gap-1.5">
                <button data-save-acc type="button" class="${BTN} text-xs px-2.5 py-1.5">Speichern</button>
                <button data-cancel-acc type="button" class="px-2.5 py-1.5 text-xs rounded border border-zinc-700 hover:bg-zinc-800 text-zinc-300">Abbrechen</button>
              </div>
            </div>
          </td>
        </tr>`);

      const editRow = tr.nextElementSibling;
      const nameInput = editRow.querySelector('[data-edit-name]');
      const saveBtn = editRow.querySelector('[data-save-acc]');
      const save = async () => {
        const name = nameInput.value.trim();
        if (!name) return toast('Bitte Bezeichnung eingeben.');
        saveBtn.disabled = true;
        try {
          const { error } = await sb.from('fin_accounts').update({
            name,
            account_class: editRow.querySelector('[data-edit-class]').value,
            parent_id: editRow.querySelector('[data-edit-parent]').value || null
          }).eq('id', acc.id);
          if (error) throw error;
          await loadAccounts();
          renderAccounts();
          toast(`Konto ${acc.id} aktualisiert`);
        } catch (e) {
          toast('Konto speichern fehlgeschlagen: ' + (e.message || e));
          saveBtn.disabled = false;
        }
      };

      saveBtn.onclick = save;
      editRow.querySelector('[data-cancel-acc]').onclick = () => editRow.remove();
      nameInput.onkeydown = (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); save(); }
        if (ev.key === 'Escape') editRow.remove();
      };
      nameInput.focus();
      nameInput.select();
    };
  });

  document.querySelectorAll('[data-toggle-acc]').forEach(btn => {
    btn.onclick = async () => {
      const acc = accounts.find(x => String(x.id) === btn.dataset.toggleAcc);
      if (!acc) return;
      const next = acc.is_active === false;
      const { error } = await sb.from('fin_accounts').update({ is_active: next }).eq('id', acc.id);
      if (error) return toast('Status-Update fehlgeschlagen: ' + error.message);
      await loadAccounts();
      renderAccounts();
    };
  });
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}

boot();
