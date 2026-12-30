// accountsView.js – Depot- & Kontenrahmen-Tab für Stash
import { AI_DEFAULTS, getAiConfig, aiTestConnection, renderAiHowToHtml } from './aiSuggest.js?v=20261230-012';
import { saveTimelineSyncKeyToProfile, saveAiConfigToProfile, isProfileSyncAvailable, getProfileAvatar, resizeAvatarFile, saveProfileAvatarToProfile, isAvatarSyncAvailable } from './profile.js?v=20261230-012';
import { openCaptureSourceDialog } from './capture.js?v=20261230-012';
import { openCashCountModal } from './cashCountModal.js?v=20261230-012';

export function createAccountsView(ctx) {
  const { sb, ledger, $, esc, eur, CARD, INPUT, BTN, toast, fetchAll, loadAccounts, openDocumentInJournal, onNavigate, onBalanceChanged } = ctx;

  // Zeitraum-Filter für Kontenrahmen & Absprung ins Belegjournal
  let periodState = { mode: 'all', dateFrom: '', dateTo: '' };
  const pad2 = n => String(n).padStart(2, '0');
  const lastDayOfMonth = (y, m1) => new Date(y, m1, 0).getDate();
  const formatDeDate = iso => /^d{4}-d{2}-d{2}$/.test(String(iso || ''))
    ? String(iso).split('-').reverse().join('.')
    : String(iso || '');
  function resolvePeriodRange(state = periodState) {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    switch (state.mode) {
      case 'month':
        return { dateFrom: `${y}-${pad2(m)}-01`, dateTo: `${y}-${pad2(m)}-${pad2(lastDayOfMonth(y, m))}`, label: 'Dieser Monat' };
      case 'prev_month': {
        const py = m === 1 ? y - 1 : y;
        const pm = m === 1 ? 12 : m - 1;
        return { dateFrom: `${py}-${pad2(pm)}-01`, dateTo: `${py}-${pad2(pm)}-${pad2(lastDayOfMonth(py, pm))}`, label: 'Letzter Monat' };
      }
      case 'year':
        return { dateFrom: `${y}-01-01`, dateTo: `${y}-12-31`, label: `Jahr ${y}` };
      case 'prev_year':
        return { dateFrom: `${y - 1}-01-01`, dateTo: `${y - 1}-12-31`, label: `Jahr ${y - 1}` };
      case 'custom': {
        const df = state.dateFrom || '';
        const dt = state.dateTo || '';
        const lbl = df && dt ? `${formatDeDate(df)} – ${formatDeDate(dt)}`
          : df ? `ab ${formatDeDate(df)}`
          : dt ? `bis ${formatDeDate(dt)}`
          : 'Gesamt';
        return { dateFrom: df, dateTo: dt, label: lbl };
      }
      default:
        return { dateFrom: '', dateTo: '', label: 'Gesamt' };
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
  { id: '1300', name: 'Forderungen & Pfandguthaben', parent: null, cls: 'asset' },
  { id: '1310', name: 'Forderungen (Auslagen / Splitwise)', parent: '1300', cls: 'asset' },
  { id: '1320', name: 'Pfandguthaben', parent: '1300', cls: 'asset' },
  { id: '1330', name: 'Aktive Rechnungsabgrenzung (ARAP)', parent: '1300', cls: 'asset' },
  { id: '1400', name: 'Vorräte (Amber Lagerbestand)', parent: null, cls: 'asset' },
  { id: '1500', name: 'Sachanlagen (Anlagevermögen)', parent: null, cls: 'asset' },
  { id: '1510', name: 'Fahrräder & Fahrzeuge', parent: '1500', cls: 'asset' },
  { id: '1520', name: 'Elektronik & Geräte', parent: '1500', cls: 'asset' },
  { id: '1530', name: 'Möbel & Einrichtung', parent: '1500', cls: 'asset' },
  { id: '1590', name: 'Sonstige Sachanlagen', parent: '1500', cls: 'asset' },
  { id: '2010', name: 'Ergebnisvortrag', parent: '2000', cls: 'equity' },
  { id: '2120', name: 'Sonstige Verbindlichkeiten', parent: '2100', cls: 'liability' },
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
  { id: '4615', name: 'Versandkosten', parent: '4600' },
  { id: '4620', name: 'Abos', parent: '4600' },
  { id: '4630', name: 'Gesundheit', parent: '4600' },
  { id: '4640', name: 'Lily & Marli', parent: '4600' },
  { id: '4650', name: 'Spenden', parent: '4600' },
  { id: '4690', name: 'Sonstiges', parent: '4600' },
  { id: '4710', name: 'Versicherungen', parent: '4700' }
];

async function seedKostenarten() {
  const have = new Set(ctx.accounts.map(a => String(a.id)));
  const rows = KOSTENARTEN.filter(k => !have.has(k.id))
    .map(k => ({ id: k.id, name: k.name, account_class: k.cls || 'expense', parent_id: k.parent, is_active: true }));
  if (!rows.length) return toast('Alle Standardkonten sind bereits angelegt.');
  // Eltern vor Kindern (1300, 1500 und 4600/4700 stehen vorn)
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

  const activePeriod = resolvePeriodRange();
  const balances = new Map(); // Soll − Haben (Beträge sind vorzeichenbehaftet: + Soll, − Haben)
  const debits = new Map();
  const credits = new Map();
  try {
    const docs = await fetchAll(() => {
      let q = sb.from('fin_documents')
        .select('id, status, posting_date, fin_document_items ( account_id, amount )')
        .neq('status', 'reversed');
      if (activePeriod.dateFrom) q = q.gte('posting_date', activePeriod.dateFrom);
      if (activePeriod.dateTo) q = q.lte('posting_date', activePeriod.dateTo);
      return q;
    });
    const visibleDocs = window.FinPrivacy?.filterDocs ? window.FinPrivacy.filterDocs(docs) : docs;
    for (const d of visibleDocs) {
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

  const visibleAccounts = window.FinPrivacy?.filterAccounts ? window.FinPrivacy.filterAccounts(ctx.accounts) : ctx.accounts;

  // Sammelkonten (z. B. 1000) zeigen die Summe ihrer Unterkonten (rekursiv) plus eigene Buchungen
  const childrenOf = new Map();
  for (const a of visibleAccounts) {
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
  visibleAccounts.forEach(a => rollup(a.id));
  // Anzeige-Saldo in natürlicher Richtung: Aktiva/Aufwand = Soll − Haben, Passiva/Eigenkapital/Ertrag = Haben − Soll
  const creditNature = a => ['liability', 'equity', 'income'].includes(window.FinReport.classify(a));
  // Deaktiviert Browser- & Passwortmanager-Heuristiken (Chrome/Edge/Firefox/Safari, Bitwarden, 1Password)
  const NO_AUTOFILL_FORM = 'autocomplete="off" novalidate data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other"';
  const NO_AUTOFILL_INPUT = 'autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other"';

  const CLS_LABEL = { asset: 'Aktiva', liability: 'Passiva', equity: 'Eigenkapital', income: 'Ertrag', expense: 'Aufwand', other: 'Sonstige' };
  const ACCOUNT_HINTS = {
    '1330': 'Zeitliche Abgrenzung (z. B. Hotel im Folgejahr bezahlt)'
  };

  const BASE_CLASSES = ['asset', 'liability', 'equity', 'income', 'expense'];
  const existingClasses = [...new Set(visibleAccounts.map(a => a.account_class).filter(Boolean))];
  const classList = [...new Set([...BASE_CLASSES, ...existingClasses])];
  const classOptionLabel = c => CLS_LABEL[c] ? `${CLS_LABEL[c]} (${c})` : c;
  const classOpts = classList.map(c => `<option value="${esc(c)}">${esc(classOptionLabel(c))}</option>`).join('');
  const parentOpts = '<option value="">(kein Oberkonto)</option>' +
    visibleAccounts.map(a => `<option value="${esc(a.id)}">${esc(a.id)} – ${esc(a.name)}</option>`).join('');

  const haveIds = new Set(ctx.accounts.map(a => String(a.id)));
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
      <form id="acc-create-form" ${NO_AUTOFILL_FORM}>
        <div class="grid sm:grid-cols-5 gap-2">
          <input id="acc-id" type="text" inputmode="numeric" pattern="[0-9]*" name="acct_nr" placeholder="Nr. (z. B. 4350)" aria-label="Kontonummer" ${NO_AUTOFILL_INPUT} class="${INPUT} font-mono text-sm">
          <input id="acc-name" type="text" name="acct_title" placeholder="Bezeichnung" aria-label="Kontobezeichnung" ${NO_AUTOFILL_INPUT} class="${INPUT} sm:col-span-2 text-sm">
          <select id="acc-class" name="acct_class" aria-label="Kontenklasse" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" class="${INPUT} text-sm">${classOpts}</select>
          <select id="acc-parent" name="acct_parent" aria-label="Oberkonto" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" class="${INPUT} text-sm">${parentOpts}</select>
        </div>
        <div class="mt-2 flex justify-between items-center gap-2">
          <span class="text-xs text-zinc-500">Kontonummern folgen dem Kontenrahmen (1xxx Aktiva/Bank, 2xxx Passiva/Karte, 3xxx Ertrag, 4xxx Aufwand).</span>
          <button id="acc-add" type="submit" class="${BTN}">Konto anlegen</button>
        </div>
      </form>
    </div>

    <div class="${CARD}">
      <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 mb-3">
        <div class="min-w-0">
          <h2 class="font-medium">Kontenrahmen (${visibleAccounts.length})</h2>
          <p class="text-xs text-zinc-500 mt-0.5">Aus aktiven Belegen (${esc(activePeriod.label)}), Oberkonten inkl. Unterkonten · Saldo in natürlicher Richtung (Aktiva/Aufwand: Soll − Haben, Passiva/Eigenkapital/Ertrag: Haben − Soll)</p>
        </div>
        <div class="flex flex-wrap items-center gap-2 shrink-0">
          <label for="acc-period-mode" class="text-xs text-zinc-400">Zeitraum</label>
          <select id="acc-period-mode" class="bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500">
            <option value="all" ${periodState.mode === 'all' ? 'selected' : ''}>Gesamt</option>
            <option value="month" ${periodState.mode === 'month' ? 'selected' : ''}>Dieser Monat</option>
            <option value="prev_month" ${periodState.mode === 'prev_month' ? 'selected' : ''}>Letzter Monat</option>
            <option value="year" ${periodState.mode === 'year' ? 'selected' : ''}>Dieses Jahr</option>
            <option value="prev_year" ${periodState.mode === 'prev_year' ? 'selected' : ''}>Vorjahr</option>
            <option value="custom" ${periodState.mode === 'custom' ? 'selected' : ''}>Von / Bis…</option>
          </select>
          ${periodState.mode === 'custom' ? `
            <input id="acc-date-from" type="date" value="${esc(periodState.dateFrom)}" aria-label="Datum von" class="bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1 text-xs text-zinc-100">
            <span class="text-xs text-zinc-500">–</span>
            <input id="acc-date-to" type="date" value="${esc(periodState.dateTo)}" aria-label="Datum bis" class="bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1 text-xs text-zinc-100">
          ` : ''}
        </div>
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
          ${visibleAccounts.map(a => {
            const net = rolled.get(a.id) || 0;
            const bal = creditNature(a) ? -net : net;
            const dr = rolledDr.get(a.id) || 0, cr = rolledCr.get(a.id) || 0;
            const isSal = !!window.FinPrivacy?.isSalaryHidden() && !!window.FinPrivacy?.isSalaryAccount(a.id, a.name);
            const mask = window.FinPrivacy?.MASK || '•••• €';
            const amtCell = v => `<td class="py-2 pr-3 text-right font-mono ${v < 0.005 ? 'text-zinc-600' : 'text-zinc-400'}">${isSal ? mask : eur(v)}</td>`;
            const active = a.is_active !== false;
            return `<tr class="border-t border-zinc-800 ${active ? '' : 'opacity-45'}">
              <td class="py-2 pr-3 font-mono text-xs"><button data-drill-acc="${esc(a.id)}" class="text-zinc-300 underline decoration-dotted hover:text-emerald-400" title="Belege im Journal öffnen">${esc(a.id)}</button></td>
              <td class="py-2 pr-3">${esc(a.name)}${a.parent_id ? ` <span class="text-xs text-zinc-500">(↳ ${esc(a.parent_id)})</span>` : ''}${childrenOf.has(a.id) ? ` <span class="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400">Sammelkonto</span>` : ''}${ACCOUNT_HINTS[a.id] ? `<div class="text-[11px] text-zinc-500">${esc(ACCOUNT_HINTS[a.id])}</div>` : ''}</td>
              <td class="py-2 pr-3 text-xs text-zinc-400">${esc(CLS_LABEL[window.FinReport.classify(a)] || a.account_class || '')}</td>
              ${amtCell(dr)}${amtCell(cr)}
              <td class="py-2 pr-3 text-right font-mono ${Math.abs(bal) < 0.005 ? 'text-zinc-500' : bal > 0 ? 'text-emerald-400' : 'text-red-400'}">${isSal ? mask : eur(bal)}</td>
              <td class="py-2 text-right whitespace-nowrap space-x-2">
                ${String(a.id) === '1200' && ledger ? `<button data-cash-count="1200" type="button" class="text-xs px-2 py-0.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 font-medium">Kassensturz</button>` : ''}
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
      <form id="ai-config-form" ${NO_AUTOFILL_FORM} class="space-y-3">
        <div class="grid grid-cols-12 gap-2 text-xs">
          <select id="ai-provider" name="ai_provider" aria-label="KI-Anbieter" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" class="col-span-12 sm:col-span-3 bg-zinc-950 border border-zinc-800 rounded px-2.5 py-2 text-zinc-200">
            <option value="gemini" ${aiCfg.provider === 'gemini' ? 'selected' : ''}>Google Gemini</option>
            <option value="anthropic" ${aiCfg.provider === 'anthropic' ? 'selected' : ''}>Anthropic Claude</option>
            <option value="openai" ${aiCfg.provider === 'openai' ? 'selected' : ''}>OpenAI ChatGPT</option>
          </select>
          <input id="ai-model" name="ai_model" type="text" value="${esc(aiCfg.model)}" placeholder="Modell (z. B. gemini-3.5-flash-lite)" aria-label="KI-Modell" ${NO_AUTOFILL_INPUT} class="col-span-12 sm:col-span-4 bg-zinc-950 border border-zinc-800 rounded px-2.5 py-2 text-zinc-200 font-mono">
          <div class="col-span-12 sm:col-span-5 flex gap-1.5">
            <input id="ai-key" name="ai_token" type="text" value="${esc(aiCfg.apiKey)}" placeholder="${esc(AI_DEFAULTS[aiCfg.provider]?.placeholder || 'API-Key einfügen…')}" aria-label="KI API-Token" ${NO_AUTOFILL_INPUT} data-masked="true" class="flex-1 min-w-0 bg-zinc-950 border border-zinc-800 rounded px-2.5 py-2 text-zinc-200 font-mono stash-secret-masked">
            <button id="ai-key-toggle" type="button" title="Token anzeigen / ausblenden" aria-label="Token anzeigen oder ausblenden" aria-pressed="false" class="px-2.5 rounded border border-zinc-700 hover:bg-zinc-800 text-zinc-300">👁</button>
          </div>
        </div>
        <div id="ai-test-msg" class="text-[11px] hidden"></div>
        <div class="flex flex-wrap justify-end gap-2">
          <button id="ai-test" type="button" class="px-3 py-1.5 text-xs rounded border border-zinc-700 hover:bg-zinc-800 text-zinc-200">Verbindung testen</button>
          ${aiCfg.apiKey ? '<button id="ai-clear" type="button" class="px-3 py-1.5 text-xs rounded border border-zinc-700 hover:bg-zinc-800 text-zinc-300">Key entfernen</button>' : ''}
          <button id="ai-save" type="button" class="px-3 py-1.5 text-xs rounded-xl stash-brand-grad font-semibold transition hover:opacity-90">${profileSynced ? 'Im Profil speichern' : 'Lokal speichern'}</button>
        </div>
      </form>
      ${renderAiHowToHtml()}
    </div>`);

  $('ai-config-form')?.addEventListener('submit', ev => ev.preventDefault());
  $('ai-provider').onchange = () => {
    const prov = $('ai-provider').value;
    $('ai-model').value = AI_DEFAULTS[prov]?.model || '';
    if ($('ai-key')) $('ai-key').placeholder = AI_DEFAULTS[prov]?.placeholder || 'API-Key einfügen…';
  };
  $('ai-key-toggle')?.addEventListener('click', () => {
    const k = $('ai-key');
    const btn = $('ai-key-toggle');
    if (!k) return;
    const nextMasked = k.dataset.masked !== 'true';
    k.dataset.masked = nextMasked ? 'true' : 'false';
    k.classList.toggle('stash-secret-masked', nextMasked);
    if (btn) btn.setAttribute('aria-pressed', nextMasked ? 'false' : 'true');
  });
  $('ai-test')?.addEventListener('click', async () => {
    const btn = $('ai-test');
    const msg = $('ai-test-msg');
    const apiKey = $('ai-key')?.value?.trim() || '';
    if (!apiKey) {
      msg.className = 'text-[11px] text-amber-300';
      msg.textContent = 'Bitte zuerst einen API-Key eingeben.';
      msg.classList.remove('hidden');
      return;
    }
    btn.disabled = true;
    msg.className = 'text-[11px] text-zinc-400';
    msg.textContent = 'Teste Verbindung…';
    msg.classList.remove('hidden');
    try {
      const r = await aiTestConnection({
        provider: $('ai-provider').value,
        model: $('ai-model').value,
        apiKey
      });
      msg.className = 'text-[11px] text-emerald-400';
      msg.textContent = `✓ Verbindung erfolgreich (${AI_DEFAULTS[r.provider]?.label || r.provider} · ${r.model})`;
    } catch (e) {
      msg.className = 'text-[11px] text-red-400';
      msg.textContent = String(e?.message || e);
    } finally {
      btn.disabled = false;
    }
  });
  $('ai-save').onclick = async () => {
    const btn = $('ai-save');
    btn.disabled = true;
    try {
      const res = await saveAiConfigToProfile(sb, {
        provider: $('ai-provider').value,
        model: $('ai-model').value,
        apiKey: $('ai-key').value
      });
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
      <form id="acc-sync-form" ${NO_AUTOFILL_FORM} class="flex flex-wrap gap-2 text-xs">
        <input id="acc-sync-key" name="timeline_sync_id" type="text" value="${esc(syncKey)}" placeholder="sync_key aus Ember einfügen…" aria-label="Timeline Sync-ID" ${NO_AUTOFILL_INPUT} class="flex-1 min-w-[14rem] bg-zinc-950 border border-zinc-800 rounded px-2.5 py-2 text-zinc-200 font-mono">
        ${syncKey ? '<button id="acc-sync-clear" type="button" class="px-3 py-1.5 rounded border border-zinc-700 hover:bg-zinc-800 text-zinc-300">Entfernen</button>' : ''}
        <button id="acc-sync-save" type="button" class="px-3 py-1.5 rounded-xl stash-brand-grad font-semibold transition hover:opacity-90">${profileSynced ? 'Im Profil speichern' : 'Lokal speichern'}</button>
      </form>
    </div>`);

  $('acc-sync-form')?.addEventListener('submit', ev => ev.preventDefault());

  $('acc-sync-save').onclick = async () => {
    const btn = $('acc-sync-save');
    btn.disabled = true;
    try {
      const res = await saveTimelineSyncKeyToProfile(sb, $('acc-sync-key').value);
      window.FinProfileUI?.refreshAvatar?.();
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
        window.FinProfileUI?.refreshAvatar?.();
        toast(res.synced ? 'Timeline sync_key aus dem Profil entfernt' : 'Timeline sync_key aus diesem Browser entfernt');
        renderAccounts();
      } catch (e) {
        toast('Timeline sync_key entfernen fehlgeschlagen: ' + (e.message || e));
        btn.disabled = false;
      }
    };
  }

  const avatarUrl = getProfileAvatar(syncKey);
  const avatarSynced = isAvatarSyncAvailable();
  const avatarSyncHint = avatarSynced
    ? 'Wird im Supabase-Profil (<code class="text-zinc-300">user_profiles.avatar_url</code>) gespeichert.'
    : 'Spalte <code class="text-zinc-300">avatar_url</code> noch nicht in <code class="text-zinc-300">user_profiles</code> – aktuell lokal (<code class="text-zinc-300">localStorage</code>) gespeichert.';
  const syncBadge = syncKey
    ? `Gekoppelt an Sync-ID <code class="text-zinc-300 font-mono">${esc(syncKey.length > 10 ? syncKey.slice(0, 6) + '…' + syncKey.slice(-4) : syncKey)}</code>`
    : 'Noch keine Sync-ID gesetzt – wird zunächst lokal gespeichert';
  root.insertAdjacentHTML('beforeend', `
    <div class="mt-4 bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-12 h-12 rounded-full bg-zinc-950 border border-zinc-800 flex items-center justify-center shrink-0 overflow-hidden text-zinc-500">
            ${avatarUrl
              ? `<img src="${esc(avatarUrl)}" alt="Profilfoto" class="w-full h-full object-cover">`
              : '<svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>'}
          </div>
          <div class="min-w-0">
            <h3 class="text-sm font-medium text-white">Profilfoto</h3>
            <p class="text-xs text-zinc-400">${syncBadge}. ${avatarSyncHint}</p>
          </div>
        </div>
        <div class="flex items-center gap-2 shrink-0 text-xs">
          ${avatarUrl ? '<button id="acc-avatar-clear" type="button" class="px-3 py-1.5 rounded border border-zinc-700 hover:bg-zinc-800 text-zinc-300">Entfernen</button>' : ''}
          <button id="acc-avatar-pick" type="button" class="min-h-[44px] px-3 py-1.5 rounded-xl stash-brand-grad font-semibold transition hover:opacity-90">${avatarUrl ? 'Foto ändern' : 'Foto wählen'}</button>
        </div>
      </div>
    </div>`);

  $('acc-avatar-pick').onclick = async () => {
    const picked = await openCaptureSourceDialog({
      title: 'Profilfoto wählen',
      subtitle: 'Kamera, Galerie / Fotos oder Bilddatei auswählen.',
      allowPdf: false,
      facing: 'user'
    });
    const file = picked?.file;
    if (!file) return;
    $('acc-avatar-pick').disabled = true;
    try {
      const dataUrl = await resizeAvatarFile(file, 160, 0.82);
      const res = await saveProfileAvatarToProfile(sb, dataUrl, syncKey);
      window.FinProfileUI?.refreshAvatar?.();
      toast(res.synced ? 'Profilfoto im Profil gespeichert' : 'Profilfoto lokal gespeichert');
      renderAccounts();
    } catch (err) {
      toast('Profilfoto speichern fehlgeschlagen: ' + (err.message || err));
      $('acc-avatar-pick').disabled = false;
    }
  };
  if ($('acc-avatar-clear')) {
    $('acc-avatar-clear').onclick = async () => {
      $('acc-avatar-clear').disabled = true;
      try {
        const res = await saveProfileAvatarToProfile(sb, '', syncKey);
        window.FinProfileUI?.refreshAvatar?.();
        toast(res.synced ? 'Profilfoto aus dem Profil entfernt' : 'Profilfoto lokal entfernt');
        renderAccounts();
      } catch (err) {
        toast('Profilfoto entfernen fehlgeschlagen: ' + (err.message || err));
        $('acc-avatar-clear').disabled = false;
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

  $('acc-create-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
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
  });

  document.querySelectorAll('[data-cash-count]').forEach(btn => {
    btn.onclick = () => {
      const bookBal = rolled.get(btn.dataset.cashCount) || 0;
      openCashCountModal({
        sb,
        ledger,
        accounts: ctx.accounts,
        bookBalance: bookBal,
        onNotify: toast,
        onSaved: async () => {
          if (typeof onBalanceChanged === 'function') onBalanceChanged();
          await renderAccounts();
        }
      }).catch(e => toast('Kassensturz konnte nicht geöffnet werden: ' + (e.message || e)));
    };
  });

  const periodSel = $('acc-period-mode');
  if (periodSel) {
    periodSel.onchange = () => {
      const mode = periodSel.value;
      if (mode === 'custom' && !periodState.dateFrom && !periodState.dateTo) {
        const cur = resolvePeriodRange({ mode: 'month' });
        periodState = { mode: 'custom', dateFrom: cur.dateFrom, dateTo: cur.dateTo };
      } else {
        periodState = { ...periodState, mode };
      }
      renderAccounts();
    };
  }
  const dfEl = $('acc-date-from');
  const dtEl = $('acc-date-to');
  if (dfEl) dfEl.onchange = () => { periodState = { ...periodState, mode: 'custom', dateFrom: dfEl.value || '' }; renderAccounts(); };
  if (dtEl) dtEl.onchange = () => { periodState = { ...periodState, mode: 'custom', dateTo: dtEl.value || '' }; renderAccounts(); };

  document.querySelectorAll('[data-drill-acc]').forEach(btn => {
    btn.onclick = () => {
      const acc = ctx.accounts.find(x => String(x.id) === btn.dataset.drillAcc);
      if (!acc) return;
      const range = resolvePeriodRange();
      const journalFilters = {
        category: [String(acc.id)],
        categoryAnySide: true,
        includeChildren: true
      };
      if (range.dateFrom) journalFilters.dateFrom = range.dateFrom;
      if (range.dateTo) journalFilters.dateTo = range.dateTo;
      if (typeof onNavigate === 'function') {
        onNavigate('tx', { filter: 'active', journalFilters });
      }
    };
  });

  document.querySelectorAll('[data-edit-acc]').forEach(btn => {
    btn.onclick = () => {
      const acc = ctx.accounts.find(x => String(x.id) === btn.dataset.editAcc);
      if (!acc) return;
      const existing = root.querySelector('[data-edit-row]');
      const wasSame = existing && existing.dataset.editRow === String(acc.id);
      if (existing) existing.remove();
      if (wasSame) return;

      const editClassOpts = classList.map(c =>
        `<option value="${esc(c)}" ${c === acc.account_class ? 'selected' : ''}>${esc(classOptionLabel(c))}</option>`
      ).join('');
      const editParentOpts = '<option value="">(kein Oberkonto)</option>' +
        ctx.accounts.filter(x => x.id !== acc.id).map(x =>
          `<option value="${esc(x.id)}" ${x.id === acc.parent_id ? 'selected' : ''}>${esc(x.id)} – ${esc(x.name)}</option>`
        ).join('');

      const tr = btn.closest('tr');
      tr.insertAdjacentHTML('afterend', `
        <tr data-edit-row="${esc(acc.id)}" class="border-t border-zinc-800 bg-zinc-950/70">
          <td colspan="7" class="py-2.5 px-2">
            <form data-edit-form ${NO_AUTOFILL_FORM} class="grid sm:grid-cols-12 gap-2 items-center">
              <input data-edit-name name="acct_edit_title" type="text" value="${esc(acc.name)}" placeholder="Bezeichnung" aria-label="Kontobezeichnung" ${NO_AUTOFILL_INPUT} class="${INPUT} text-sm sm:col-span-5">
              <select data-edit-class name="acct_edit_class" aria-label="Kontenklasse" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" class="${INPUT} text-sm sm:col-span-2">${editClassOpts}</select>
              <select data-edit-parent name="acct_edit_parent" aria-label="Oberkonto" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" class="${INPUT} text-sm sm:col-span-3">${editParentOpts}</select>
              <div class="sm:col-span-2 flex justify-end gap-1.5">
                <button data-save-acc type="submit" class="${BTN} text-xs px-2.5 py-1.5">Speichern</button>
                <button data-cancel-acc type="button" class="px-2.5 py-1.5 text-xs rounded border border-zinc-700 hover:bg-zinc-800 text-zinc-300">Abbrechen</button>
              </div>
            </form>
          </td>
        </tr>`);

      const editRow = tr.nextElementSibling;
      const editForm = editRow.querySelector('[data-edit-form]');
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

      editForm.addEventListener('submit', (ev) => { ev.preventDefault(); save(); });
      editForm.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape') editRow.remove();
      });
      editRow.querySelector('[data-cancel-acc]').onclick = () => editRow.remove();
      nameInput.focus();
      nameInput.select();
    };
  });

  document.querySelectorAll('[data-toggle-acc]').forEach(btn => {
    btn.onclick = async () => {
      const acc = ctx.accounts.find(x => String(x.id) === btn.dataset.toggleAcc);
      if (!acc) return;
      const next = acc.is_active === false;
      const { error } = await sb.from('fin_accounts').update({ is_active: next }).eq('id', acc.id);
      if (error) return toast('Status-Update fehlgeschlagen: ' + error.message);
      await loadAccounts();
      renderAccounts();
    };
  });
}

  return { renderDepot, renderAccounts };
}
