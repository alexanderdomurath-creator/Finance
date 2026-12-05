// Stash – Hauptbuch-UI & Supabase-Integration
import { LedgerService } from './ledger.js?v=9';
import { BankImporter, BANK_PROFILES } from './importer.js?v=9';
import { JournalController } from './journalView.js?v=9';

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
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), 4000);
}

const ledger = new LedgerService(sb);
const importer = new BankImporter(sb, ledger);
const journal = new JournalController(sb, ledger, toast);

let accounts = [];
let currentTab = ['import', 'tx', 'depot', 'accounts'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'import';
let pendingImport = null; // { file, profileKey, bankAccountId, rows }

// ---------- Auth ----------
async function boot() {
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
  sb.auth.onAuthStateChange((_e, s) => showSession(s));
}

async function showSession(session) {
  $('view-login').classList.toggle('hidden', !!session);
  $('view-main').classList.toggle('hidden', !session);
  $('userbox').innerHTML = session ? `${esc(session.user.email)} · <button id="btn-logout" class="underline">Abmelden</button>` : '';
  if (session) {
    $('btn-logout').onclick = () => sb.auth.signOut();
    await loadAccounts();
    render();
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
document.querySelectorAll('.tab').forEach(b => b.onclick = () => { currentTab = b.dataset.tab; render(); });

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
  const summaryIds = new Set(['1000', '1100', '2000', '2100']);
  const pay = active.filter(a => !summaryIds.has(String(a.id)) && a.id !== '1900' && /^(10|11|12|21)\d{2}$/.test(String(a.id)));
  return pay.length ? pay : active.filter(a => !summaryIds.has(String(a.id)));
}

// ---------- Rendering ----------
function render() {
  document.querySelectorAll('.tab').forEach(b => {
    const on = b.dataset.tab === currentTab;
    b.className = 'tab px-3 py-1.5 rounded-lg ' + (on ? 'bg-emerald-600 text-white' : 'bg-zinc-900 border border-zinc-800 hover:bg-zinc-800');
  });
  ({ import: renderImport, tx: renderTx, depot: renderDepot, accounts: renderAccounts })[currentTab]();
}

// ----- Import (Hauptbuch / Belege) -----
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
    <div class="${CARD} space-y-3">
      <div class="grid sm:grid-cols-3 gap-3">
        <label class="text-sm text-zinc-400">Bankprofil
          <select id="imp-profile" class="${INPUT} w-full mt-1">${profileOpts}</select>
        </label>
        <label class="text-sm text-zinc-400">Buchungskonto (Bank / Karte)
          <select id="imp-acc" class="${INPUT} w-full mt-1">${accOpts}</select>
        </label>
        <label class="text-sm text-zinc-400">Datei (CSV)
          <input id="imp-file" type="file" class="${INPUT} w-full mt-1">
        </label>
      </div>
      <p class="text-xs text-zinc-500">
        Jeder Bankumsatz wird als ausgeglichener Beleg ins Hauptbuch gebucht (Gegenkonto aus Händler-Regel oder <code class="text-zinc-300">4990</code> Klärungskonto; offene Ember-Kassenbons auf <code class="text-zinc-300">1900</code> werden automatisch ausgeglichen).
      </p>
    </div>
    <div id="imp-preview" class="mt-4"></div>`;

  $('imp-profile').onchange = async () => {
    const prof = BANK_PROFILES[$('imp-profile').value];
    if (prof && [...$('imp-acc').options].some(o => o.value === prof.accountId)) {
      $('imp-acc').value = prof.accountId;
    }
    const f = $('imp-file').files?.[0];
    if (f) await handlePreviewFile(f);
  };

  $('imp-acc').onchange = () => {
    if (pendingImport) pendingImport.bankAccountId = $('imp-acc').value;
  };

  $('imp-file').onchange = async e => {
    const f = e.target.files?.[0];
    if (f) await handlePreviewFile(f);
  };
}

async function handlePreviewFile(file) {
  const out = $('imp-preview');
  out.innerHTML = `<div class="${CARD} text-sm text-zinc-400">Lese „${esc(file.name)}“ (${Math.round(file.size / 1024)} KB)…</div>`;
  try {
    const forced = $('imp-profile').value;
    const prev = await importer.previewCsvFile(file, forced);

    // Wenn Profil automatisch erkannt wurde, Zielkonto passend vorwählen
    if (!forced && prev.profile?.accountId && [...$('imp-acc').options].some(o => o.value === prev.profile.accountId)) {
      $('imp-acc').value = prev.profile.accountId;
    }

    const bankAccountId = $('imp-acc').value || prev.profile.accountId;
    pendingImport = { file, profileKey: prev.profileKey, bankAccountId, rows: prev.rows };

    const accObj = accounts.find(a => a.id === bankAccountId);
    const accLabel = accObj ? `${accObj.id} – ${accObj.name}` : bankAccountId;

    out.innerHTML = `
      <div class="${CARD}">
        <p class="mb-3 text-sm">
          Profil: <b>${esc(prev.profile.label || prev.profileKey)}</b> · Zielkonto: <b>${esc(accLabel)}</b> ·
          <b>${prev.rows.length}</b> buchbare Umsätze
          ${prev.ignoredZero ? ` · ${prev.ignoredZero} Null-Zeilen (0,00 €) übersprungen` : ''}
          ${prev.skippedInvalid ? ` · ${prev.skippedInvalid} vorgemerkte/ungültige Zeilen ignoriert` : ''}
        </p>
        <div class="max-h-80 overflow-auto">
          <table class="w-full text-sm">
            ${prev.rows.slice(0, 150).map(t => `
              <tr class="border-t border-zinc-800">
                <td class="py-1 pr-2 whitespace-nowrap font-mono text-xs text-zinc-400">${esc(t.postingDate)}</td>
                <td class="pr-2">${esc(t.counterparty)}</td>
                <td class="pr-2 text-zinc-500">${esc((t.purpose || '').slice(0, 70))}</td>
                <td class="text-right whitespace-nowrap font-mono ${t.amount < 0 ? '' : 'text-emerald-400'}">${eur(t.amount)}</td>
              </tr>
            `).join('')}
          </table>
        </div>
        <button id="imp-go" class="${BTN} mt-3" ${prev.rows.length ? '' : 'disabled'}>Ins Hauptbuch importieren</button>
        <p id="imp-status" class="text-sm mt-3 hidden"></p>
      </div>`;

    $('imp-go').onclick = runImport;
  } catch (e) {
    pendingImport = null;
    out.innerHTML = `<div class="${CARD} text-amber-400 text-sm">${esc(e.message || e)}</div>`;
  }
}

async function runImport() {
  const p = pendingImport;
  if (!p) return;
  const btn = $('imp-go');
  const status = $('imp-status');
  btn.disabled = true;
  status.classList.remove('hidden');

  const say = (msg, bad = false) => {
    status.textContent = msg;
    status.className = 'text-sm mt-3 ' + (bad ? 'text-amber-400' : 'text-zinc-300');
  };

  try {
    const targetAcc = $('imp-acc')?.value || p.bankAccountId;
    say('Starte Verbuchung im Hauptbuch…');
    const stats = await importer.importCsvFile(p.file, p.profileKey, {
      bankAccountId: targetAcc,
      onProgress: (done, total) => say(`Verbuche Belege… ${done} / ${total}`)
    });

    pendingImport = null;
    $('imp-preview').innerHTML = `
      <div class="${CARD} text-emerald-400 text-sm">
        ✓ Import abgeschlossen: <b>${stats.booked}</b> neue Belege gebucht${stats.clearedEmber ? `, <b>${stats.clearedEmber}</b> Ember-Kassenbons (1900) ausgeglichen` : ''}${stats.skippedDuplicates ? `, <b>${stats.skippedDuplicates}</b> Duplikate übersprungen` : ''}${stats.ignoredZero ? `, ${stats.ignoredZero} Null-Zeilen ignoriert` : ''}.
        Siehe Tab „Buchungen“.
      </div>`;
  } catch (e) {
    console.error('Import fehlgeschlagen', e);
    say('Import fehlgeschlagen: ' + (e.message || e) + (e.details ? ' – ' + e.details : ''), true);
    btn.disabled = false;
  }
}

// ----- Buchungen (Journal & Split-Editor) -----
async function renderTx() {
  $('tab-content').innerHTML = `<div class="${CARD} text-sm text-zinc-400">Lade Journal…</div>`;
  try {
    await journal.init($('tab-content'));
  } catch (e) {
    console.error('Journal laden fehlgeschlagen', e);
    $('tab-content').innerHTML = `<div class="${CARD} text-amber-400 text-sm">Journal laden fehlgeschlagen: ${esc(e.message || e)}</div>`;
  }
}

// ----- Depot -----
async function renderDepot() {
  $('tab-content').innerHTML = `<div class="${CARD} text-sm text-zinc-400">Lade Depot…</div>`;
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
    $('tab-content').innerHTML = `<div class="${CARD}">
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
      $('tab-content').innerHTML = `<div class="${CARD} text-sm text-zinc-400">Depot-Tabellen (<code class="text-zinc-300">fin_depot_events</code>) sind im aktuellen Hauptbuch-Schema nicht aktiv.</div>`;
    } else {
      $('tab-content').innerHTML = `<div class="${CARD} text-amber-400 text-sm">${esc(msg)}</div>`;
    }
  }
}

// ----- Kontenrahmen (fin_accounts & Salden) -----
async function renderAccounts() {
  $('tab-content').innerHTML = `<div class="${CARD} text-sm text-zinc-400">Lade Kontenrahmen & Salden…</div>`;

  const balances = new Map();
  try {
    const docs = await fetchAll(() =>
      sb.from('fin_documents')
        .select('id, status, fin_document_items ( account_id, amount )')
        .neq('status', 'reversed')
    );
    for (const d of docs) {
      for (const it of (d.fin_document_items || [])) {
        balances.set(it.account_id, (balances.get(it.account_id) || 0) + Number(it.amount || 0));
      }
    }
  } catch (e) {
    console.warn('Salden konnten nicht berechnet werden:', e);
  }

  const existingClasses = [...new Set(accounts.map(a => a.account_class).filter(Boolean))];
  const classList = existingClasses.length ? existingClasses : ['asset', 'liability', 'equity', 'income', 'expense'];
  const classOpts = classList.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  const parentOpts = '<option value="">(kein Oberkonto)</option>' +
    accounts.map(a => `<option value="${esc(a.id)}">${esc(a.id)} – ${esc(a.name)}</option>`).join('');

  $('tab-content').innerHTML = `
    <div class="${CARD} mb-4">
      <h2 class="font-medium mb-3">Neues Konto im Kontenrahmen</h2>
      <div class="grid sm:grid-cols-5 gap-2">
        <input id="acc-id" placeholder="Nr. (z. B. 4350)" class="${INPUT} font-mono text-sm">
        <input id="acc-name" placeholder="Bezeichnung" class="${INPUT} sm:col-span-2 text-sm">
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
        <span class="text-xs text-zinc-500">Salden aus aktiven Belegen</span>
      </div>
      <div class="overflow-auto">
        <table class="w-full text-sm">
          <tr class="text-left text-xs text-zinc-500">
            <th class="pb-2 pr-3">Konto</th>
            <th class="pb-2 pr-3">Bezeichnung</th>
            <th class="pb-2 pr-3">Klasse</th>
            <th class="pb-2 pr-3 text-right">Saldo</th>
            <th class="pb-2 text-right">Status</th>
          </tr>
          ${accounts.map(a => {
            const bal = balances.get(a.id) || 0;
            const active = a.is_active !== false;
            return `<tr class="border-t border-zinc-800 ${active ? '' : 'opacity-45'}">
              <td class="py-2 pr-3 font-mono text-xs text-zinc-300">${esc(a.id)}</td>
              <td class="py-2 pr-3">${esc(a.name)}${a.parent_id ? ` <span class="text-xs text-zinc-500">(↳ ${esc(a.parent_id)})</span>` : ''}</td>
              <td class="py-2 pr-3 text-xs text-zinc-400">${esc(a.account_class || '')}</td>
              <td class="py-2 pr-3 text-right font-mono ${Math.abs(bal) < 0.005 ? 'text-zinc-500' : bal > 0 ? 'text-emerald-400' : 'text-zinc-200'}">${eur(bal)}</td>
              <td class="py-2 text-right">
                <button data-toggle-acc="${esc(a.id)}" class="text-xs underline text-zinc-400 hover:text-zinc-200">
                  ${active ? 'aktiv' : 'inaktiv'}
                </button>
              </td>
            </tr>`;
          }).join('') || '<tr><td colspan="5" class="text-zinc-500 py-3">Keine Konten vorhanden.</td></tr>'}
        </table>
      </div>
    </div>`;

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
