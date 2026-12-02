// Stash – UI & Supabase. Parser-Logik steht in parse.js (global FinParse).
const SUPABASE_URL = 'https://odaxtofsxgzptrmwmpge.supabase.co';           // gleiches Projekt wie Fuel & Flow
const SUPABASE_ANON_KEY = 'sb_publishable_g6QltrJ_o277vLibdAx8AQ_XY74jXcq'; // publishable Key, Schutz liegt in RLS
// Der Standard-Auth-Lock (navigator.locks) kann bei installierter App + offenem Browser-Tab hängen und
// alle Abfragen blockieren. Für diese Ein-Nutzer-App reicht ein No-Op-Lock.
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { lock: async (_name, _timeout, fn) => await fn() } });
const withTimeout = (promise, ms, label) => Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label}: Zeitüberschreitung nach ${ms / 1000} s`)), ms))]);

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const CARD = 'bg-zinc-900 border border-zinc-800 rounded-xl p-4';
const INPUT = 'bg-zinc-950 border border-zinc-800 rounded px-3 py-2';
const BTN = 'bg-emerald-600 hover:bg-emerald-500 rounded px-3 py-2 text-sm';

let accounts = [];
let currentTab = ['import', 'tx', 'depot', 'accounts'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'import'; // App-Shortcuts (#tx …)
let pending = null; // Importvorschau

function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 3500);
}

// ---------- Auth ----------
async function boot() {
  let session = null;
  try { // getSession kann hängen (blockierter Auth-Lock) -> nach 8 s trotzdem das Login zeigen
    session = await Promise.race([
      sb.auth.getSession().then(r => r.data.session),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Zeitüberschreitung beim Laden der Anmeldung')), 8000)),
    ]);
  } catch (e) { $('login-msg').textContent = e.message; }
  $('boot').classList.add('hidden');
  await showSession(session);
  sb.auth.onAuthStateChange((_e, s) => showSession(s));
}
async function showSession(session) {
  $('view-login').classList.toggle('hidden', !!session);
  $('view-main').classList.toggle('hidden', !session);
  $('userbox').innerHTML = session ? `${esc(session.user.email)} · <button id="btn-logout" class="underline">Abmelden</button>` : '';
  if (session) { $('btn-logout').onclick = () => sb.auth.signOut(); await loadAccounts(); render(); }
}
async function auth(kind) {
  const email = $('email').value.trim(), password = $('password').value;
  const { error } = kind === 'signup' ? await sb.auth.signUp({ email, password }) : await sb.auth.signInWithPassword({ email, password });
  $('login-msg').textContent = error ? error.message : (kind === 'signup' ? 'Bestätigungs-Mail prüfen, dann anmelden.' : '');
}
$('btn-login').onclick = () => auth('login');
$('btn-signup').onclick = () => auth('signup');
document.querySelectorAll('.tab').forEach(b => b.onclick = () => { currentTab = b.dataset.tab; render(); });

// ---------- Daten ----------
async function loadAccounts() {
  const { data, error } = await sb.from('fin_accounts').select('*').order('created_at');
  if (error) return toast('Konten laden fehlgeschlagen: ' + error.message);
  accounts = data || [];
}

async function fetchAll(buildQuery) { // paginiert (PostgREST-Limit 1000)
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await buildQuery().range(from, from + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

// ---------- Rendering ----------
function render() {
  document.querySelectorAll('.tab').forEach(b => {
    const on = b.dataset.tab === currentTab;
    b.className = 'tab px-3 py-1.5 rounded-lg ' + (on ? 'bg-emerald-600 text-white' : 'bg-zinc-900 border border-zinc-800 hover:bg-zinc-800');
  });
  ({ import: renderImport, tx: renderTx, depot: renderDepot, accounts: renderAccounts })[currentTab]();
}

// ----- Konten -----
function renderAccounts() {
  const profileOpts = '<option value="">(kein Profil)</option>' + Object.entries(FinParse.PROFILES).map(([id, p]) => `<option value="${id}">${esc(p.label)}</option>`).join('');
  $('tab-content').innerHTML = `
    <div class="${CARD} mb-4"><h2 class="font-medium mb-3">Neues Konto</h2>
      <div class="grid sm:grid-cols-5 gap-2">
        <input id="acc-name" placeholder="Name (z. B. DKB Giro)" class="${INPUT} sm:col-span-2">
        <select id="acc-type" class="${INPUT}"><option value="giro">Girokonto</option><option value="card">Kreditkarte</option><option value="cash">Bargeld</option><option value="depot">Depot</option></select>
        <select id="acc-profile" class="${INPUT}">${profileOpts}</select>
        <button id="acc-add" class="${BTN}">Anlegen</button>
      </div>
      <p class="text-xs text-zinc-500 mt-2">Trade Republic: zwei Konten anlegen – „TR Verrechnung“ (Girokonto) und „TR Depot“ (Depot), beide mit Profil Trade Republic.</p>
    </div>
    <div class="${CARD}"><table class="w-full text-sm">${accounts.map(a => `<tr class="border-t border-zinc-800"><td class="py-2">${esc(a.name)}</td><td>${esc(a.type)}</td><td class="text-zinc-500">${esc(a.profile || '')}</td><td class="text-right"><button data-close="${a.id}" class="text-xs underline text-zinc-400">${a.closed_at ? 'geschlossen ' + a.closed_at : 'als geschlossen markieren'}</button></td></tr>`).join('') || '<tr><td class="text-zinc-500">Noch keine Konten.</td></tr>'}</table></div>`;
  $('acc-add').onclick = async () => {
    const name = $('acc-name').value.trim();
    if (!name) return toast('Bitte einen Kontonamen eingeben.');
    $('acc-add').disabled = true;
    try {
      const { error } = await sb.from('fin_accounts').insert({ name, type: $('acc-type').value, profile: $('acc-profile').value || null });
      if (error) throw error;
      await loadAccounts(); render();
      toast(`Konto „${name}“ angelegt`);
    } catch (e) {
      console.error('Konto anlegen fehlgeschlagen', e);
      toast('Konto anlegen fehlgeschlagen: ' + (e.message || e));
      if ($('acc-add')) $('acc-add').disabled = false;
    }
  };
  document.querySelectorAll('[data-close]').forEach(b => b.onclick = async () => {
    const a = accounts.find(x => x.id === b.dataset.close); if (a.closed_at) return;
    await sb.from('fin_accounts').update({ closed_at: new Date().toISOString().slice(0, 10) }).eq('id', a.id);
    await loadAccounts(); render();
  });
}

// ----- Import -----
async function decodeFile(file) {
  let buf;
  try { buf = await file.arrayBuffer(); } catch { // manche Cloud-Dateien (Drive) lassen sich nur per FileReader lesen
    buf = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Datei konnte nicht gelesen werden – bitte zuerst auf das Gerät herunterladen.')); r.readAsArrayBuffer(file); });
  }
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('windows-1252').decode(buf); }
  return text.replace(/^﻿/, '');
}

function renderImport() {
  const open = accounts.filter(a => !a.closed_at);
  if (!accounts.length) { $('tab-content').innerHTML = `<div class="${CARD}">Lege zuerst unter „Konten“ ein Konto an.</div>`; return; }
  $('tab-content').innerHTML = `
    <div class="${CARD} space-y-3">
      <div class="grid sm:grid-cols-2 gap-2">
        <label class="text-sm text-zinc-400">Zielkonto<select id="imp-acc" class="${INPUT} w-full mt-1">${open.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select></label>
        <label class="text-sm text-zinc-400">Datei (CSV)<input id="imp-file" type="file" class="${INPUT} w-full mt-1"></label>
      </div>
      <label class="text-sm text-zinc-400 block">Trade-Republic-Import: Verrechnungskonto für Karten-/Einzahlungsbuchungen
        <select id="imp-cash" class="${INPUT} w-full mt-1"><option value="">(nicht importieren)</option>${open.filter(a => a.type !== 'depot').map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select></label>
      <p class="text-xs text-zinc-500">Dateien werden nur im Browser geparst. IBANs, Mandats- und Gläubigerreferenzen werden vor dem Upload entfernt.</p>
    </div><div id="imp-preview" class="mt-4"></div>`;
  $('imp-file').onchange = async e => { const f = e.target.files[0]; if (f) await previewImport(f); };
}

async function previewImport(file) {
  const out = $('imp-preview');
  const step = msg => { out.innerHTML = `<div class="${CARD} text-sm text-zinc-400">${esc(msg)}</div>`; };
  try {
    step(`Lese „${file.name}“ (${Math.round(file.size / 1024)} KB)…`);
    const text = await decodeFile(file);
    step('Erkenne Format…');
    let res = null, lastErr = null;
    for (const delimiter of ['', ';', ',', '\t']) { // erst automatisch, dann feste Trennzeichen
      try { res = await FinParse.parseRows(Papa.parse(text, { skipEmptyLines: false, delimiter }).data); break; } catch (e) { lastErr = e; }
    }
    if (!res) throw lastErr || new Error('Format nicht erkannt.');
    step(`${res.transactions.length + res.events.length} Zeilen erkannt – prüfe auf Duplikate…`);
    const acc = accounts.find(a => a.id === $('imp-acc').value);
    const cashId = $('imp-cash').value || null;
    const isTR = res.profileId === 'trade_republic';
    if (isTR && acc.type !== 'depot') throw new Error('Trade-Republic-Datei bitte in ein Depot-Konto importieren.');
    if (!isTR && acc.type === 'depot') throw new Error('Diese Datei gehört in ein Giro-/Kartenkonto, nicht ins Depot.');

    const txAccount = isTR ? cashId : acc.id;
    const txs = txAccount ? res.transactions : [];
    const evs = isTR ? res.events : [];

    // vorhandene Hashes für Duplikaterkennung
    // Rein kosmetisch: der Import selbst ignoriert Duplikate per Upsert. Hängt die Abfrage, geht es nach 15 s ohne Vorprüfung weiter.
    const known = new Set(), knownEv = new Set();
    let dupNote = '';
    try {
      await withTimeout((async () => {
        if (txs.length) {
          const dates = txs.map(t => t.booking_date).sort();
          (await fetchAll(() => sb.from('fin_transactions').select('raw_hash').eq('account_id', txAccount).gte('booking_date', dates[0]).lte('booking_date', dates.at(-1)))).forEach(r => known.add(r.raw_hash));
        }
        if (evs.length) (await fetchAll(() => sb.from('fin_depot_events').select('raw_hash').eq('account_id', acc.id))).forEach(r => knownEv.add(r.raw_hash));
      })(), 15000, 'Duplikatprüfung');
    } catch (e) {
      console.error(e);
      known.clear(); knownEv.clear();
      dupNote = ` · Vorprüfung auf Duplikate übersprungen (${e.message}) – beim Import werden vorhandene Buchungen automatisch ignoriert`;
    }

    txs.forEach(t => t.dup = known.has(t.raw_hash));
    evs.forEach(e => e.dup = knownEv.has(e.raw_hash));
    pending = { txAccount, depotId: acc.id, txs, evs };
    const newTx = txs.filter(t => !t.dup), newEv = evs.filter(e => !e.dup);
    const skippedTr = isTR && !txAccount ? res.transactions.length : 0;

    out.innerHTML = `<div class="${CARD}">
      <p class="mb-3 text-sm">Profil: <b>${esc(FinParse.PROFILES[res.profileId].label)}</b> · ${newTx.length} neue Buchungen${evs.length ? `, ${newEv.length} neue Depot-Ereignisse` : ''} · ${txs.length - newTx.length + evs.length - newEv.length} Duplikate übersprungen · ${res.skipped} Zeilen ignoriert (z. B. vorgemerkt)${dupNote}${skippedTr ? ` · ${skippedTr} Verrechnungskonto-Buchungen ohne Zielkonto nicht importiert` : ''}</p>
      <div class="max-h-80 overflow-auto"><table class="w-full text-sm">${txs.slice(0, 200).map(t => `<tr class="border-t border-zinc-800 ${t.dup ? 'opacity-40' : ''}"><td class="py-1 pr-2">${t.booking_date}</td><td class="pr-2">${esc(t.counterparty)}</td><td class="pr-2 text-zinc-500">${esc(t.purpose.slice(0, 60))}</td><td class="text-right ${t.amount < 0 ? '' : 'text-emerald-400'}">${eur(t.amount)}</td><td class="pl-2 text-xs text-zinc-500">${t.dup ? 'Duplikat' : t.is_transfer ? 'Umbuchung' : ''}</td></tr>`).join('')}
        ${evs.slice(0, 200).map(e => `<tr class="border-t border-zinc-800 ${e.dup ? 'opacity-40' : ''}"><td class="py-1 pr-2">${e.event_date}</td><td class="pr-2">${esc(e.name || e.isin)}</td><td class="pr-2 text-zinc-500">${e.kind} ${e.quantity || ''}</td><td class="text-right">${eur(e.amount)}</td><td class="pl-2 text-xs text-zinc-500">${e.dup ? 'Duplikat' : ''}</td></tr>`).join('')}</table></div>
      <button id="imp-go" class="${BTN} mt-3" ${newTx.length + newEv.length ? '' : 'disabled'}>Importieren</button></div>`;
    $('imp-go').onclick = commitImport;
  } catch (e) { pending = null; out.innerHTML = `<div class="${CARD} text-amber-400">${esc(e.message)}</div>`; }
}

async function commitImport() {
  const p = pending; if (!p) return;
  const btn = $('imp-go');
  btn.disabled = true;

  let status = $('imp-status');
  if (!status) {
    status = document.createElement('p');
    status.id = 'imp-status';
    status.className = 'text-sm mt-3';
    btn.after(status);
  }
  const say = (msg, bad) => {
    status.textContent = msg;
    status.className = 'text-sm mt-3 ' + (bad ? 'text-amber-400' : 'text-zinc-300');
  };

  // Upsert mit 1x automatischem Retry (fängt Supabase Cold-Starts & kurzzeitige Locks ab)
  const upsert = async (table, chunk, onConflict) => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await withTimeout(
          sb.from(table).upsert(chunk, { onConflict, ignoreDuplicates: true }),
          30000,
          'Speichern in ' + table
        );
        if (res.error) throw res.error;
        return;
      } catch (err) {
        if (attempt === 2) throw err;
        say(`Verbindung träge – wiederhole Paket in ${table}…`);
        await new Promise(r => setTimeout(r, 1500));
      }
    }
  };

  try {
    // 1. Vorab im Client nach raw_hash deduplizieren (verhindert Konflikte innerhalb desselben Chunks)
    const uniqueTxMap = new Map();
    for (const t of p.txs) {
      if (!t.dup && !uniqueTxMap.has(t.raw_hash)) {
        uniqueTxMap.set(t.raw_hash, {
          account_id: p.txAccount,
          booking_date: t.booking_date,
          amount: t.amount,
          counterparty: t.counterparty,
          purpose: t.purpose,
          raw_hash: t.raw_hash,
          is_transfer: t.is_transfer
        });
      }
    }
    const rows = [...uniqueTxMap.values()];

    // 2. 100er-Pakete halten einzelne RLS-/Upsert-Transaktionen unter 1 Sekunde
    const STEP = 100;
    for (let i = 0; i < rows.length; i += STEP) {
      say(`Speichere Buchungen… ${Math.min(i + STEP, rows.length)} / ${rows.length}`);
      await upsert('fin_transactions', rows.slice(i, i + STEP), 'user_id,raw_hash');
    }

    // 3. Depot-Ereignisse ebenfalls vorab deduplizieren & in 100er-Paketen speichern
    const evs = p.evs.filter(e => !e.dup);
    if (evs.length) {
      say('Speichere Wertpapiere…');
      const instruments = [...new Map(evs.map(e => [e.isin, { isin: e.isin, name: e.name }])).values()];
      await upsert('fin_instruments', instruments, 'user_id,isin');

      const uniqueEvMap = new Map();
      for (const e of evs) {
        if (!uniqueEvMap.has(e.raw_hash)) {
          uniqueEvMap.set(e.raw_hash, {
            account_id: p.depotId,
            isin: e.isin,
            event_date: e.event_date,
            kind: e.kind,
            quantity: e.quantity,
            amount: e.amount,
            fee: e.fee,
            tax: e.tax,
            raw_hash: e.raw_hash
          });
        }
      }
      const erows = [...uniqueEvMap.values()];

      for (let i = 0; i < erows.length; i += STEP) {
        say(`Speichere Depot-Ereignisse… ${Math.min(i + STEP, erows.length)} / ${erows.length}`);
        await upsert('fin_depot_events', erows.slice(i, i + STEP), 'user_id,raw_hash');
      }
    }

    pending = null;
    $('imp-preview').innerHTML = `<div class="${CARD} text-emerald-400">✓ Import abgeschlossen: ${rows.length} Buchungen${evs.length ? `, ${evs.length} Depot-Ereignisse` : ''} verarbeitet (vorhandene wurden automatisch übersprungen). Siehe Tab „Buchungen“.</div>`;
  } catch (e) {
    console.error('Import fehlgeschlagen', e);
    say('Import fehlgeschlagen: ' + (e.message || e) + (e.details ? ' – ' + e.details : ''), true);
    btn.disabled = false;
  }
}

// ----- Buchungen -----
async function renderTx() {
  $('tab-content').innerHTML = `<div class="${CARD}">Lade…</div>`;
  const [{ data, error }] = await Promise.all([sb.from('fin_transactions').select('*').order('booking_date', { ascending: false }).limit(300)]);
  if (error) return toast(error.message);
  const name = id => (accounts.find(a => a.id === id) || {}).name || '';
  $('tab-content').innerHTML = `<div class="${CARD}">
    <div class="flex items-center justify-between mb-3"><span class="text-sm text-zinc-400">Letzte ${data.length} Buchungen</span>
      <button id="tx-pair" class="${BTN}">Umbuchungen abgleichen</button></div>
    <div class="overflow-auto"><table class="w-full text-sm">${data.map(t => `<tr class="border-t border-zinc-800 ${t.is_transfer ? 'opacity-50' : ''}"><td class="py-1 pr-2 whitespace-nowrap">${t.booking_date}</td><td class="pr-2 text-zinc-500">${esc(name(t.account_id))}</td><td class="pr-2">${esc(t.counterparty)}<div class="text-xs text-zinc-500">${esc(t.purpose.slice(0, 80))}</div></td><td class="text-right whitespace-nowrap ${t.amount < 0 ? '' : 'text-emerald-400'}">${eur(t.amount)}</td><td class="pl-2 text-xs text-zinc-500">${t.is_transfer ? 'Umbuchung' : ''}</td></tr>`).join('')}</table></div></div>`;
  $('tx-pair').onclick = async () => {
    const all = await fetchAll(() => sb.from('fin_transactions').select('id,account_id,booking_date,amount').is('transfer_pair_id', null).order('booking_date'));
    const pairs = FinParse.pairTransfers(all);
    for (const [a, b] of pairs) {
      const pid = crypto.randomUUID();
      await sb.from('fin_transactions').update({ is_transfer: true, transfer_pair_id: pid }).in('id', [a, b]);
    }
    toast(`${pairs.length} Umbuchungspaare gefunden`); renderTx();
  };
}

// ----- Depot -----
async function renderDepot() {
  $('tab-content').innerHTML = `<div class="${CARD}">Lade…</div>`;
  try {
    const [events, inst, prices] = await Promise.all([
      fetchAll(() => sb.from('fin_depot_events').select('id,account_id,isin,event_date,kind,quantity,amount')),
      fetchAll(() => sb.from('fin_instruments').select('*')),
      fetchAll(() => sb.from('fin_prices').select('*').order('price_date', { ascending: false })),
    ]);
    // Depotüberträge (TR -> DKB) paaren: Stückzahl bleibt erhalten, kein Kauf/Verkauf
    const unpaired = events.filter(e => e.kind.startsWith('transfer_'));
    const dpairs = FinParse.pairDepotTransfers(unpaired);
    const name = isin => (inst.find(i => i.isin === isin) || {}).name || isin;
    const latest = {}; prices.forEach(p => { if (!latest[p.isin]) latest[p.isin] = p; });
    const byIsin = {};
    events.forEach(e => { const h = byIsin[e.isin] ||= { qty: 0, invested: 0 }; h.qty += +e.quantity; if (e.kind === 'buy') h.invested -= +e.amount; });
    const rows = Object.entries(byIsin).filter(([, h]) => Math.abs(h.qty) > 1e-6);
    const total = rows.reduce((s, [isin, h]) => s + (latest[isin] ? h.qty * +latest[isin].price : 0), 0);
    $('tab-content').innerHTML = `<div class="${CARD}">
      <div class="flex justify-between mb-3"><h2 class="font-medium">Bestände (alle Depots)</h2><span class="text-sm text-zinc-400">Marktwert: <b class="text-zinc-200">${eur(total)}</b></span></div>
      <table class="w-full text-sm"><tr class="text-zinc-500 text-left"><th>Wertpapier</th><th class="text-right">Stück</th><th class="text-right">Investiert</th><th class="text-right">Kurs (€)</th></tr>
      ${rows.map(([isin, h]) => `<tr class="border-t border-zinc-800"><td class="py-1">${esc(name(isin))}<div class="text-xs text-zinc-500">${esc(isin)}</div></td><td class="text-right">${h.qty.toFixed(4)}</td><td class="text-right">${eur(h.invested)}</td>
        <td class="text-right"><input data-price="${esc(isin)}" value="${latest[isin] ? latest[isin].price : ''}" placeholder="Kurs" class="${INPUT} w-24 text-right py-1"></td></tr>`).join('') || '<tr><td class="text-zinc-500 py-2">Keine Bestände – Trade-Republic-Export importieren.</td></tr>'}</table>
      <p class="text-xs text-zinc-500 mt-3">${dpairs.length} Depotübertrag(e) erkannt (Stückzahl wandert zwischen Depots, kein Kauf/Verkauf). Kurse werden vorerst manuell gepflegt.</p></div>`;
    document.querySelectorAll('[data-price]').forEach(inp => inp.onchange = async () => {
      const price = FinParse.parseNumber(inp.value); if (isNaN(price)) return;
      const { error } = await sb.from('fin_prices').upsert({ isin: inp.dataset.price, price_date: new Date().toISOString().slice(0, 10), price }, { onConflict: 'user_id,isin,price_date' });
      toast(error ? error.message : 'Kurs gespeichert'); if (!error) renderDepot();
    });
  } catch (e) { toast(e.message); }
}

if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));

boot();
