// importView.js – CSV-Import-Tab, SAP-PDF-Gehaltsimport & Live-Verbuchungsmonitor für Stash
import { createPayslipView } from './payslipView.js?v=20261231-011';

export function createImportView(ctx) {
  const { sb, $, esc, eur, CARD, INPUT, BTN, toast, fetchAll, getPaymentAccounts, refreshOpenBadge, importer, ledger, diag, BANK_PROFILES, onImportDoneTx, openDocumentInJournal } = ctx;
  const payslipView = createPayslipView(ctx);
  let pendingImport = null;
  let coverageAccountFilter = 'all';

// ----- Import (Hauptbuch / Belege) -----
function isCsvFile(file) {
  if (!file) return false;
  const name = String(file.name || '').toLowerCase();
  return name.endsWith('.csv');
}

function isPdfFile(file) {
  if (!file) return false;
  const name = String(file.name || '').toLowerCase();
  return name.endsWith('.pdf') || file.type === 'application/pdf';
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
}

function renderImport() {
  if (!ctx.accounts.length) {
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
          <span class="px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300 border border-zinc-700">SAP Gehalt (PDF)</span>
        </div>
      </div>

      <!-- CSV / PDF Dropzone -->
      <div id="imp-dropzone" class="group relative border-2 border-dashed border-zinc-700 hover:border-emerald-500/70 bg-zinc-950/60 hover:bg-zinc-950 rounded-xl p-6 text-center cursor-pointer transition">
        <input id="imp-file" type="file" accept=".csv,text/csv,.pdf,application/pdf" class="hidden">
        <div id="imp-drop-idle" class="flex flex-col items-center gap-2">
          <div class="w-11 h-11 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 flex items-center justify-center group-hover:scale-105 transition">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 16V4m0 0l-4 4m4-4l4 4M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2"/>
            </svg>
          </div>
          <div class="text-sm font-medium text-zinc-200">
            CSV- oder SAP-PDF-Datei hier ablegen oder <span class="text-emerald-400 underline">durchsuchen</span>
          </div>
          <div class="text-xs text-zinc-500">
            Kontoauszüge (<code class="text-zinc-400">.csv</code>) oder SAP-Gehaltsabrechnungen (<code class="text-zinc-400">.pdf</code>) · Sensible Daten werden lokal bereinigt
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
        <label id="imp-acc-wrap" class="text-xs font-medium text-zinc-400">
          <span>Buchungskonto im Hauptbuch</span>
          <select id="imp-acc" class="${INPUT} w-full mt-1 text-sm text-zinc-200">${accOpts}</select>
        </label>
        <div id="imp-multi-acc-hint" class="hidden text-xs text-sky-200 bg-sky-500/10 border border-sky-500/30 rounded-xl px-3 py-2 flex items-center gap-2">
          <span class="inline-flex items-center justify-center w-5 h-5 rounded-full bg-sky-500/20 text-sky-300 shrink-0 text-[11px] font-bold">⇄</span>
          <span>Automatische Aufteilung: <b>CASH → 1030</b>, <b>TRADING → 1030 ↔ 1110</b>, <b>DELIVERY → 1110 ↔ 1120</b></span>
        </div>
      </div>
    </div>
    <div id="imp-preview" class="mt-4"></div>
    <div id="imp-coverage" class="mt-4 scroll-mt-4"></div>
    <div id="imp-payslips" class="mt-4"></div>`;

  let selectedFile = null;

  const updateAccountModeUi = (profileKey) => {
    const isMulti = Boolean(BANK_PROFILES[profileKey]?.multiAccount);
    $('imp-acc-wrap')?.classList.toggle('hidden', isMulti);
    $('imp-multi-acc-hint')?.classList.toggle('hidden', !isMulti);
  };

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
      updateAccountModeUi($('imp-profile')?.value || '');
    }
  };

  const acceptChosenFile = async (file) => {
    if (!file) return;
    if (isPdfFile(file)) {
      $('imp-file').value = '';
      await payslipView.handlePdfFile(file, $('imp-payslips'));
      return;
    }
    if (!isCsvFile(file)) {
      $('imp-file').value = '';
      toast('Bitte eine .csv- oder .pdf-Datei auswählen.');
      $('imp-preview').innerHTML = `<div class="${CARD} border-amber-500/40 text-amber-300 text-sm">„${esc(file.name)}“ wird nicht unterstützt. Bitte wähle einen <code class="text-amber-200">.csv</code>-Kontoauszug oder eine <code class="text-amber-200">.pdf</code>-Gehaltsabrechnung aus.</div>`;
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
    const pk = $('imp-profile').value;
    const prof = BANK_PROFILES[pk];
    updateAccountModeUi(pk);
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
        const accObj = ctx.accounts.find(a => a.id === pendingImport.bankAccountId);
        badge.textContent = accObj ? `${accObj.id} – ${accObj.name}` : pendingImport.bankAccountId;
      }
      refreshPreviewDuplicates(pendingImport.preview.rows, pendingImport.bankAccountId);
    }
  };

  loadImportCoverage();
  payslipView.renderPayslipSection($('imp-payslips'));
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
  const isDkbAccount = a => /\bdkb\b/i.test(String(a?.name || '')) || /^(1010|2110)$/.test(String(a?.id || ''));
  const completenessAccounts = importedAccounts.filter(isDkbAccount);
  const unimportedAccounts = importAccounts.filter(a => (cov.accountTotals[String(a.id)] || 0) === 0);
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth(); // 0-basiert
  const curYear = String(currentYear);
  const curMonth = currentMonth + 1;
  const MONTHS_SHORT = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

  const filterPills = importAccounts.length > 1 ? `
    <div class="flex flex-wrap gap-1.5">
      <button type="button" data-cov-acc="all" class="px-2.5 py-1 rounded-lg text-xs border transition ${coverageAccountFilter === 'all' ? 'stash-brand-grad font-semibold border-transparent' : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:bg-zinc-800'}">
        Alle Konten <span class="opacity-75">(${cov.totalDocs.toLocaleString('de-DE')})</span>
      </button>
      ${importAccounts.map(a => {
        const cnt = cov.accountTotals[String(a.id)] || 0;
        const on = coverageAccountFilter === String(a.id);
        return `<button type="button" data-cov-acc="${esc(a.id)}" class="px-2.5 py-1 rounded-lg text-xs border transition ${on ? 'stash-brand-grad font-semibold border-transparent' : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:bg-zinc-800'}">
          ${esc(a.id)} · ${esc(a.name)} <span class="opacity-75">(${cnt.toLocaleString('de-DE')})</span>
        </button>`;
      }).join('')}
    </div>` : '';

  const checkCompleteness = coverageAccountFilter === 'all' && completenessAccounts.length > 0;
  const showMultiAcc = checkCompleteness && completenessAccounts.length > 1;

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
          const yearNum = Number(y);
          const monthIndex = m - 1;
          const isFuture = yearNum > currentYear || (yearNum === currentYear && monthIndex > currentMonth);

          const presentAccs = checkCompleteness ? completenessAccounts.filter(a => (entry?.byAccount?.[String(a.id)] || 0) > 0) : [];
          const missingAccs = checkCompleteness ? completenessAccounts.filter(a => !(entry?.byAccount?.[String(a.id)] > 0)) : [];
          const isPartial = checkCompleteness && count > 0 && missingAccs.length > 0 && !isFuture;

          if (count > 0 && (m <= expected || expected === 0)) {
            covered++;
            if (!isPartial) fullMonths++;
          }

          let cls;
          if (isFuture) {
            cls = 'bg-zinc-900/40 border-zinc-800 text-zinc-500';
          } else if (count > 0) {
            cls = isPartial
              ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
              : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300';
          } else {
            cls = 'bg-emerald-950/40 border-emerald-700/40 text-emerald-300/70';
          }

          let tip = `${window.FinReport.monthLabel(ym)}: ${count} ${count === 1 ? 'Beleg' : 'Belege'}`;
          if (count === 0) {
            tip = `${window.FinReport.monthLabel(ym)}: ${isFuture ? 'Zukünftiger Monat (noch nicht fällig)' : 'Keine Importe (leer / ohne Buchungen)'}`;
            if (!isFuture && checkCompleteness) tip += ` (DKB ohne Belege: ${completenessAccounts.map(a => `${a.id} ${a.name}`).join(', ')})`;
          } else if (coverageAccountFilter === 'all' && entry?.byAccount) {
            const parts = Object.entries(entry.byAccount)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([aid, c]) => `${aid}${accNameById.has(aid) ? ' ' + accNameById.get(aid) : ''}: ${c}`);
            if (parts.length) tip += ` (${parts.join(', ')})`;
            if (isPartial) tip += ` · DKB fehlt: ${missingAccs.map(a => `${a.id} ${a.name}`).join(', ')}`;
          }

          const subBadge = showMultiAcc && count > 0
            ? `<div class="text-[10px] font-mono leading-tight mt-0.5 ${isPartial ? 'text-amber-400' : 'text-emerald-400/75'}">${presentAccs.length}/${completenessAccounts.length} DKB</div>`
            : '';

          tiles.push(`
            <div title="${esc(tip)}" data-ym="${esc(ym)}" class="cov-tile rounded-lg border px-1.5 py-1.5 text-center select-none ${cls}">
              <div class="text-[11px] font-medium leading-tight">${MONTHS_SHORT[m - 1]}</div>
              <div class="text-[11px] font-mono mt-0.5 leading-tight">${count > 0 ? count : '–'}</div>
              ${subBadge}
            </div>
          `);
        }

        const allDone = expected > 0 && (checkCompleteness ? fullMonths === expected : covered === expected);
        const badgeCls = allDone
          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
          : covered > 0
            ? 'bg-emerald-950/40 text-emerald-300/80 border-emerald-700/40'
            : 'bg-zinc-800 text-zinc-400 border-zinc-700';
        const badgeText = showMultiAcc && expected > 0
          ? `${allDone ? '✓ ' : ''}${fullMonths}/${expected} Monate komplett`
          : expected > 0
            ? `${allDone ? '✓ ' : ''}${checkCompleteness ? fullMonths : covered}/${expected} Monate`
            : `${covered}/12 Monate`;
        const pendingFuture = Math.max(0, 12 - expected);
        const badgeTitle = expected > 0
          ? `${checkCompleteness ? fullMonths : covered} von ${expected} vergangenen/aktuellen Monaten ${checkCompleteness ? 'bei DKB vollständig' : 'mit Belegen'} (0-Beleg-Monate gelten als leer/erledigt${pendingFuture > 0 ? `, ${pendingFuture} Zukunftsmonate noch ausstehend` : ''})`
          : `Zukünftiges Jahr (${covered}/12 Monate mit Belegen)`;

        const accBreakdownHtml = checkCompleteness && expected > 0 ? `
          <div class="flex flex-wrap gap-1.5 pt-0.5">
            ${completenessAccounts.map(a => {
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
                <span title="${esc(badgeTitle)}" class="px-2 py-0.5 rounded-full text-[11px] border ${badgeCls}">${badgeText}</span>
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

function formatTrFeeHint(t) {
  const parts = [];
  if (Number(t.fee) > 0.004) parts.push(`Gebühr ${eur(t.fee)}`);
  if (Number(t.tax) > 0.004) parts.push(`Steuer ${eur(t.tax)}`);
  return parts.join(' · ');
}

function renderMultiRouteCell(t, idx, accounts) {
  const kind = t.bookingKind || 'cash';
  if (kind === 'trading') {
    const dirLabel = t.amount < 0 ? 'Kauf' : 'Verkauf';
    return `
      <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-medium bg-sky-500/15 text-sky-300 border border-sky-500/35 whitespace-nowrap" title="${dirLabel}: Umbuchung ohne GuV-Wirkung">
        ⇄ ${esc(t.routeLabel || '1030 ↔ 1110')}
      </span>`;
  }
  if (kind === 'delivery') {
    const candidates = (accounts || []).filter(a => a.account_class === 'asset' && a.is_active !== false && String(a.id) !== '1110' && String(a.id) !== '1000' && String(a.id) !== '1100');
    const defaultCounter = String(t.counterAccountId || '1120');
    const hasDefault = candidates.some(a => String(a.id) === defaultCounter);
    const opts = [
      ...(!hasDefault ? `<option value="${esc(defaultCounter)}" selected>${esc(defaultCounter)} – Gegenkonto</option>` : ''),
      ...candidates.map(a => `<option value="${esc(a.id)}" ${String(a.id) === defaultCounter ? 'selected' : ''}>${esc(a.id)} – ${esc(a.name)}</option>`)
    ].join('');
    const dirText = t.amount < 0 ? '1110 →' : '→ 1110';
    return `
      <div class="flex flex-col items-start gap-1">
        <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/35 whitespace-nowrap" title="Prüfpflichtige Depot-Umbuchung – Gegenkonto bei Bedarf anpassen">
          ⚠ Prüfen · ${dirText} ${esc(defaultCounter)}
        </span>
        <select class="imp-row-counter-acc bg-zinc-950 border border-amber-500/35 rounded px-1.5 py-0.5 text-[10px] text-zinc-200 max-w-[165px]" data-idx="${idx}" title="Gegenkonto für Depotübertrag">
          ${opts}
        </select>
      </div>`;
  }
  return `
    <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono bg-zinc-800 text-zinc-300 border border-zinc-700 whitespace-nowrap">
      ${esc(t.targetBankAccountId || '1030')}
    </span>`;
}

async function handlePreviewFile(file) {
  const out = $('imp-preview');
  out.innerHTML = `<div class="${CARD} text-sm text-zinc-400 flex items-center gap-2"><span class="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span> Analysiere „${esc(file.name)}“…</div>`;
  try {
    const forced = $('imp-profile').value;
    const prev = await importer.previewCsvFile(file, forced);
    const isMultiAccount = Boolean(prev.profile?.multiAccount);

    $('imp-detected-badge')?.classList.toggle('hidden', !!forced);
    $('imp-acc-wrap')?.classList.toggle('hidden', isMultiAccount);
    $('imp-multi-acc-hint')?.classList.toggle('hidden', !isMultiAccount);

    if (!isMultiAccount && !forced && prev.profile?.accountId && [...$('imp-acc').options].some(o => o.value === prev.profile.accountId)) {
      $('imp-acc').value = prev.profile.accountId;
    }
    const missingProfileAcc = !isMultiAccount && prev.profile?.accountId && ![...$('imp-acc').options].some(o => o.value === prev.profile.accountId);

    const bankAccountId = isMultiAccount ? (prev.profile.accountId || '1030') : ($('imp-acc').value || prev.profile.accountId);
    pendingImport = { file, profileKey: prev.profileKey, bankAccountId, preview: prev, dedupeDone: false, isMultiAccount };

    const accObj = ctx.accounts.find(a => a.id === bankAccountId);
    const accLabel = isMultiAccount
      ? 'Automatische Aufteilung (1030 / 1110 / 1120)'
      : (accObj ? `${accObj.id} – ${accObj.name}` : bankAccountId);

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
                ${isMultiAccount ? '<th class="text-left py-2 px-3 font-medium">Zielkonto / Typ</th>' : ''}
                <th class="text-left py-2 px-3 font-medium">Gegenpartei</th>
                <th class="text-left py-2 px-3 font-medium hidden sm:table-cell">Verwendungszweck</th>
                <th class="text-right py-2 px-3 font-medium">Betrag</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-zinc-800/70">
              ${prev.rows.slice(0, 150).map((t, idx) => {
                const feeHint = isMultiAccount ? formatTrFeeHint(t) : '';
                return `
                <tr class="hover:bg-zinc-800/30" data-preview-row="${idx}">
                  <td class="py-1.5 px-3 whitespace-nowrap font-mono text-xs text-zinc-400 align-top">${esc(t.postingDate)}</td>
                  ${isMultiAccount ? `<td class="py-1.5 px-3 align-top">${renderMultiRouteCell(t, idx, ctx.accounts)}</td>` : ''}
                  <td class="py-1.5 px-3 text-zinc-200 max-w-[200px] sm:max-w-[260px] align-top">
                    <div class="truncate">${esc(t.counterparty || '–')}</div>
                    ${feeHint ? `<div class="text-[10px] text-amber-300/90 mt-0.5">${esc(feeHint)}</div>` : ''}
                    <div class="imp-row-op-badge mt-0.5 hidden"></div>
                  </td>
                  <td class="py-1.5 px-3 text-zinc-500 text-xs truncate max-w-[260px] hidden sm:table-cell align-top">${esc((t.purpose || '').slice(0, 80))}</td>
                  <td class="py-1.5 px-3 text-right whitespace-nowrap font-mono text-xs font-medium align-top ${t.amount < 0 ? 'text-zinc-200' : 'text-emerald-400'}">${t.amount >= 0 ? '+' : ''}${eur(t.amount)}</td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
        ${prev.rows.length > 150 ? `<p class="text-xs text-zinc-500">Vorschau zeigt die ersten 150 von ${prev.rows.length} Umsätzen – beim Import werden alle verarbeitet.</p>` : ''}

        <div id="imp-dedupe-box"></div>
        <div id="imp-invoice-match-box"></div>
        <div id="imp-ember-match-box"></div>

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
    refreshPreviewInvoiceMatches(prev.rows);
    refreshPreviewEmberMatches(prev.rows);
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
            const dupSourceHint = m.legacyDepotMatch
              ? `Depot-Altbuchung auf ${m.matchedAccount || doc.account_id}: `
              : 'Bereits gebucht: ';
            return `
              <label class="flex items-start justify-between gap-2 py-1.5 text-xs cursor-pointer">
                <span class="flex items-start gap-2 min-w-0">
                  <input type="checkbox" class="imp-dup-skip mt-0.5 rounded border-amber-500/50 bg-zinc-950 text-amber-500 focus:ring-0" data-idx="${m.idx}" checked>
                  <span class="min-w-0">
                    <span class="block text-zinc-100 truncate">CSV: ${esc(tx.postingDate)} · ${esc(tx.counterparty || 'Buchung')}${tx.routeLabel ? ` · ${esc(tx.routeLabel)}` : ''}</span>
                    <span class="block text-[11px] text-amber-300/80 truncate">${esc(dupSourceHint)}${esc(docLabel)}</span>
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

async function refreshPreviewEmberMatches(rows) {
  const box = $('imp-ember-match-box');
  if (!box || !rows?.length || !window.FinClearing) return;
  try {
    const openDocs = await importer.fetchOpenEmberReceipts();
    if (!openDocs.length) {
      if (pendingImport) {
        pendingImport.emberMatchLoaded = true;
        pendingImport.openEmberDocs = [];
        pendingImport.emberMatchByIdx = new Map();
      }
      box.innerHTML = '';
      return;
    }

    const matches = window.FinClearing.matchCsvRowsToEmber1900(rows, openDocs, []);
    const hits = matches.filter((m) => m.tier === 'strong' || m.tier === 'possible');
    if (pendingImport) {
      pendingImport.emberMatchLoaded = true;
      pendingImport.openEmberDocs = openDocs;
      pendingImport.emberMatchByIdx = new Map(matches.map((m) => [m.rowIndex, m]));
    }
    if (!hits.length) {
      box.innerHTML = '';
      return;
    }

    const strongCount = hits.filter((h) => h.tier === 'strong').length;
    const possibleCount = hits.filter((h) => h.tier === 'possible').length;

    const formatCandLabel = (c) => {
      if (c.matchType === 'n:1') {
        const names = c.docs.map(d => `${d.fin_merchants?.name || 'Bon'} (${eur(d.openAmount ?? d.total_amount)})`).join(' + ');
        return `n:1 Sammelausgleich (${c.docs.length} Bons · ${eur(c.totalOpen)}): ${names}`;
      }
      const d = c.docs[0];
      return `1:1 · ${d.doc_date || ''} · ${d.fin_merchants?.name || 'Ember-Bon'} · Offen ${eur(d.openAmount ?? d.total_amount)}`;
    };

    box.innerHTML = `
      <div class="rounded-lg border border-sky-500/30 bg-sky-500/5 p-3 space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-xs text-sky-200">
            <b>Ember 1900 Verrechnung erkannt:</b> ${strongCount} starker Vorschlag · ${possibleCount} möglicher Treffer
          </div>
          <span class="text-[11px] text-zinc-400">Nur angehakte Zeilen gleichen 1900-Bons direkt aus (1:1 &amp; n:1)</span>
        </div>
        <div class="space-y-2 max-h-64 overflow-auto">
          ${hits.map((m) => {
            const b = m.best;
            const tx = m.row;
            const isStrong = m.tier === 'strong';
            const isBatch = b.matchType === 'n:1';
            const hasDiff = Math.abs(b.diff) > 0.005;
            const badge = isStrong
              ? `<span class="px-2 py-0.5 rounded-full text-[11px] bg-sky-500/20 text-sky-300 border border-sky-500/40">★ ${isBatch ? 'n:1 Sammel' : '1:1'} (${b.score}/100)</span>`
              : `<span class="px-2 py-0.5 rounded-full text-[11px] bg-amber-500/20 text-amber-300 border border-amber-500/40">⚠ ${m.ambiguous ? 'Mehrdeutig' : 'Möglicher Treffer'} (${b.score}/100)</span>`;

            const optionMap = new Map();
            const allOptions = [];
            for (const c of m.candidates || []) {
              const key = c.docIds.join(',');
              if (!optionMap.has(key)) {
                optionMap.set(key, c);
                allOptions.push({ key, label: formatCandLabel(c), diff: c.diff });
              }
            }
            for (const od of openDocs) {
              const key = String(od.id);
              if (!optionMap.has(key)) {
                const diff = Math.round((Math.abs(tx.amount) - (Number(od.openAmount ?? od.total_amount) || 0)) * 100) / 100;
                allOptions.push({
                  key,
                  label: `1:1 · ${od.doc_date || ''} · ${od.fin_merchants?.name || 'Ember-Bon'} · Offen ${eur(od.openAmount ?? od.total_amount)}`,
                  diff
                });
              }
            }

            return `
              <div class="rounded-lg border ${isStrong ? 'border-sky-500/30 bg-zinc-950/80' : 'border-amber-500/30 bg-zinc-950/80'} p-2.5 space-y-1.5 text-xs">
                <div class="flex flex-wrap items-start justify-between gap-2">
                  <label class="flex items-start gap-2 cursor-pointer min-w-0">
                    <input type="checkbox" class="imp-ember-confirm mt-0.5 rounded border-sky-500/50 bg-zinc-950 text-sky-500" data-idx="${m.rowIndex}" ${isStrong ? 'checked' : ''}>
                    <span class="min-w-0">
                      <span class="block font-medium text-zinc-100 truncate">CSV: ${esc(tx.postingDate)} · ${esc(tx.counterparty || 'Umsatz')} · ${eur(tx.amount)}</span>
                      <span class="block text-[11px] text-zinc-400 truncate">${esc((tx.purpose || '').slice(0, 90))}</span>
                    </span>
                  </label>
                  ${badge}
                </div>
                <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400 pl-6">
                  <span class="text-zinc-400">${esc(b.reasons.join(' · '))}</span>
                  ${hasDiff ? `<span class="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">Differenz: ${b.diff >= 0 ? '+' : ''}${b.diff.toFixed(2).replace('.', ',')} €</span>` : ''}
                </div>
                <div class="pl-6 grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                  <select class="imp-ember-select ${INPUT} sm:col-span-2 w-full py-1 px-2 text-xs text-zinc-200" data-idx="${m.rowIndex}">
                    ${allOptions.map((o, i) => `<option value="${esc(o.key)}" ${i === 0 ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
                  </select>
                  <select class="imp-ember-diff-acc ${INPUT} w-full py-1 px-2 text-xs text-zinc-300" data-idx="${m.rowIndex}" title="Behandlung einer eventuellen Differenz">
                    <option value="">Restbetrag offen / 4990</option>
                    <option value="4990">Differenz auf 4990</option>
                    <option value="4890">Differenz ausbuchen (4890)</option>
                  </select>
                </div>
              </div>`;
          }).join('')}
        </div>
      </div>`;
  } catch (e) {
    console.warn('Ember-1900-Matching übersprungen:', e);
  }
}

async function refreshPreviewInvoiceMatches(rows) {
  const box = $('imp-invoice-match-box');
  if (!box || !rows?.length || !window.FinInvoices) return;
  try {
    const { data: openInvs, error } = await sb
      .from('fin_invoices')
      .select('*')
      .in('clearing_status', ['open', 'partially_cleared'])
      .order('due_date', { ascending: true });
    if (error) {
      if (/fin_invoices|does not exist|42P01|PGRST205/i.test(String(error.message || ''))) return;
      throw error;
    }
    const openInvoices = openInvs || [];
    if (pendingImport) {
      pendingImport.invoiceMatchLoaded = true;
      pendingImport.openInvoices = openInvoices;
      pendingImport.invoiceMatchByIdx = new Map();
    }
    if (!openInvoices.length) {
      box.innerHTML = '';
      return;
    }

    const matches = window.FinInvoices.matchCsvRowsToInvoices(rows, openInvoices);
    const hits = matches.filter((m) => m.tier === 'strong' || m.tier === 'possible');
    if (pendingImport) {
      pendingImport.invoiceMatchLoaded = true;
      pendingImport.openInvoices = openInvoices;
      pendingImport.invoiceMatchByIdx = new Map(matches.map((m) => [m.rowIndex, m]));
    }
    // OP-Badges direkt in der CSV-Vorschautabelle setzen (Vorrang vor Auto-Kategorisierung)
    document.querySelectorAll('#imp-preview [data-preview-row] .imp-row-op-badge').forEach((el) => {
      el.classList.add('hidden');
      el.innerHTML = '';
    });
    for (const m of hits) {
      const badgeEl = document.querySelector(`#imp-preview [data-preview-row="${m.rowIndex}"] .imp-row-op-badge`);
      if (!badgeEl || !m.best?.invoice) continue;
      const inv = m.best.invoice;
      const accId = String(inv.payable_account_id || '2120');
      const tip = [inv.vendor_name, inv.invoice_number ? `#${inv.invoice_number}` : null, `Offen ${eur(inv.open_amount)}`].filter(Boolean).join(' · ');
      const isStrong = m.tier === 'strong';
      badgeEl.classList.remove('hidden');
      badgeEl.innerHTML = isStrong
        ? `<span title="${esc(tip)}" class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">OP-Match ${esc(accId)}${inv.invoice_number ? ` · #${esc(inv.invoice_number)}` : ''}</span>`
        : `<span title="${esc(tip)}" class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/35">OP prüfen ${esc(accId)}${inv.invoice_number ? ` · #${esc(inv.invoice_number)}` : ''}</span>`;
    }
    if (!hits.length) {
      box.innerHTML = '';
      return;
    }

    const strongCount = hits.filter((h) => h.tier === 'strong').length;
    const possibleCount = hits.filter((h) => h.tier === 'possible').length;

    box.innerHTML = `
      <div class="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-xs text-emerald-200">
            <b>Offene Posten / Rechnungen erkannt:</b> ${strongCount} starker OP-Match · ${possibleCount} unsicherer/mehrdeutiger Vorschlag
          </div>
          <span class="text-[11px] text-zinc-400">Vorrang vor Auto-Kategorisierung · Ausgleich gegen Sonstige Verbindlichkeiten (2120)</span>
        </div>
        <div class="space-y-2 max-h-64 overflow-auto">
          ${hits.map((m) => {
            const tx = m.row;
            const b = m.best;
            const bd = b.breakdown;
            const invAcc = String(b.invoice.payable_account_id || '2120');
            const isStrong = m.tier === 'strong';
            const tierBadge = isStrong
              ? `<span class="px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">★ OP-Match → ${esc(invAcc)} (${b.score}/100)</span>`
              : `<span class="px-2 py-0.5 rounded-full text-[11px] bg-amber-500/20 text-amber-300 border border-amber-500/40">⚠ ${m.ambiguous ? 'Mehrdeutig' : 'Unsicherer Vorschlag'} (${b.score}/100)</span>`;
            return `
              <div class="rounded-lg border ${isStrong ? 'border-emerald-500/30 bg-zinc-950/80' : 'border-amber-500/30 bg-zinc-950/80'} p-2.5 space-y-1.5 text-xs">
                <div class="flex flex-wrap items-start justify-between gap-2">
                  <label class="flex items-start gap-2 cursor-pointer min-w-0">
                    <input type="checkbox" class="imp-inv-confirm mt-0.5 rounded border-emerald-500/50 bg-zinc-950 text-emerald-500" data-idx="${m.rowIndex}" ${isStrong ? 'checked' : ''}>
                    <span class="min-w-0">
                      <span class="block font-medium text-zinc-100 truncate">CSV: ${esc(tx.postingDate)} · ${esc(tx.counterparty || 'Umsatz')} · ${eur(tx.amount)}</span>
                      <span class="block text-[11px] text-zinc-400 truncate">${esc((tx.purpose || '').slice(0, 90))}</span>
                    </span>
                  </label>
                  ${tierBadge}
                </div>
                <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400 pl-6">
                  <span class="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800">Betrag ${bd.amount}/45</span>
                  <span class="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800">IBAN ${bd.iban}/20</span>
                  <span class="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800">Ref/Partner ${bd.reference}/15</span>
                  <span class="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800">Datum ${bd.date}/20</span>
                  ${b.partnerMatched ? `<span class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">Partner ✓</span>` : ''}
                  <span class="text-zinc-500">${esc(b.reasons.join(' · '))}</span>
                </div>
                <div class="pl-6">
                  <select class="imp-inv-select ${INPUT} w-full py-1 px-2 text-xs text-zinc-200" data-idx="${m.rowIndex}">
                    ${openInvoices.map((inv) => `<option value="${esc(inv.id)}" ${inv.id === b.invoice.id ? 'selected' : ''}>${esc(inv.vendor_name)}${inv.invoice_number ? ` · #${esc(inv.invoice_number)}` : ''} · Offen ${eur(inv.open_amount)}${inv.due_date ? ` (fällig ${inv.due_date})` : ''}</option>`).join('')}
                  </select>
                </div>
              </div>`;
          }).join('')}
        </div>
      </div>`;
  } catch (e) {
    console.warn('Rechnungs-Matching übersprungen:', e);
  }
}

function outcomeBadgeHtml(item) {
  switch (item.outcome) {
    case 'cleared_invoice':
      return `<span class="px-2 py-0.5 rounded text-[11px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">✓ Rechnung ${esc(item.targetAccount)}</span>`;
    case 'cleared_ember':
      return `<span class="px-2 py-0.5 rounded text-[11px] bg-sky-500/15 text-sky-300 border border-sky-500/30 shrink-0">⚡ Bon 1900</span>${item.emberCoOpen ? ` <span class="px-2 py-0.5 rounded text-[11px] bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">Kontierung offen</span>` : ''}`;
    case 'booked_transfer':
      return `<span class="px-2 py-0.5 rounded text-[11px] bg-sky-500/15 text-sky-300 border border-sky-500/30 shrink-0">⇄ ${esc(item.targetAccount)}</span>`;
    case 'booked_rule':
      return `<span class="px-2 py-0.5 rounded text-[11px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">✓ Konto ${esc(item.targetAccount)}</span>`;
    case 'booked_4990':
      return `<span class="px-2 py-0.5 rounded text-[11px] bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">● Klärung 4990</span>`;
    case 'duplicate':
      return `<span class="px-2 py-0.5 rounded text-[11px] bg-zinc-800 text-zinc-400 border border-zinc-700 shrink-0">↺ Duplikat</span>`;
    case 'error':
      return `<span class="px-2 py-0.5 rounded text-[11px] bg-red-500/15 text-red-300 border border-red-500/30 shrink-0">✕ Fehler</span>`;
    default:
      return `<span class="px-2 py-0.5 rounded text-[11px] bg-zinc-800 text-zinc-300 shrink-0">Gebucht</span>`;
  }
}

async function runImport() {
  const p = pendingImport;
  if (!p) return;

  const targetAcc = p.isMultiAccount ? (p.bankAccountId || '1030') : ($('imp-acc')?.value || p.bankAccountId);
  const counterAccountOverrides = new Map();
  document.querySelectorAll('#imp-preview .imp-row-counter-acc').forEach((sel) => {
    const idx = Number(sel.dataset.idx);
    const val = String(sel.value || '').trim();
    if (Number.isFinite(idx) && val) counterAccountOverrides.set(idx, val);
  });
  const skipIndices = new Set(
    [...document.querySelectorAll('#imp-dedupe-box .imp-dup-skip:checked')].map(el => Number(el.dataset.idx))
  );
  const minDate = $('imp-min-date')?.value || '';
  if (minDate) {
    p.preview.rows.forEach((r, idx) => {
      if (r.postingDate && r.postingDate < minDate) skipIndices.add(idx);
    });
  }
  const invoiceMatches = pendingImport?.invoiceMatchLoaded ? new Map() : null;
  if (invoiceMatches && pendingImport?.openInvoices?.length) {
    document.querySelectorAll('#imp-invoice-match-box .imp-inv-confirm:checked').forEach((chk) => {
      const idx = Number(chk.dataset.idx);
      const sel = document.querySelector(`#imp-invoice-match-box .imp-inv-select[data-idx="${idx}"]`);
      const invId = sel?.value;
      const inv = pendingImport.openInvoices.find((i) => i.id === invId);
      const matchEntry = pendingImport.invoiceMatchByIdx?.get(idx);
      const cand = matchEntry?.candidates?.find((c) => c.invoice.id === invId) || matchEntry?.best;
      if (inv) {
        invoiceMatches.set(idx, {
          invoice: inv,
          score: cand?.score ?? null,
          breakdown: cand?.breakdown ?? null
        });
      }
    });
  }

  const emberMatches = pendingImport?.emberMatchLoaded ? new Map() : null;
  if (emberMatches && pendingImport?.openEmberDocs?.length) {
    document.querySelectorAll('#imp-ember-match-box .imp-ember-confirm:checked').forEach((chk) => {
      const idx = Number(chk.dataset.idx);
      const sel = document.querySelector(`#imp-ember-match-box .imp-ember-select[data-idx="${idx}"]`);
      const diffSel = document.querySelector(`#imp-ember-match-box .imp-ember-diff-acc[data-idx="${idx}"]`);
      const docIds = String(sel?.value || '').split(',').map(s => s.trim()).filter(Boolean);
      if (docIds.length) {
        emberMatches.set(idx, {
          docIds,
          differenceAccountId: diffSel?.value || null,
          matchSource: 'manual_import'
        });
      }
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
          <div class="text-[11px] uppercase tracking-wider text-zinc-500">Ignoriert / Fehler</div>
          <div id="cnt-err" class="text-lg font-mono font-semibold text-zinc-400 mt-0.5">${p.preview.ignoredZero + p.preview.skippedInvalid}</div>
          <div id="cnt-err-sub" class="text-[11px] text-zinc-500">${p.preview.ignoredZero}× 0,00 € · ${p.preview.skippedInvalid} vorgem./ung.</div>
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
    const supabaseUrl = String(ctx.supabaseUrl || sb?.supabaseUrl || '').replace(/\/+$/, '');
    const supabaseAnonKey = String(ctx.supabaseAnonKey || sb?.supabaseKey || '');
    if (!supabaseUrl || !supabaseAnonKey) {
      diag.add('Diagnose-Pings übersprungen: Supabase-Konfiguration (URL oder Anon-Key) fehlt.');
      return;
    }
    for (let i = 1; i <= 3; i++) {
      const t = performance.now();
      try {
        const r = await fetch(`${supabaseUrl}/auth/v1/health`, { headers: { apikey: supabaseAnonKey }, cache: 'no-store' });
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
        const r = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
          headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${token || supabaseAnonKey}` },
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
    diag.add('Duplikat-Vorabprüfung: gezielte gechunkte raw_hash-Abfrage (.in) statt 1000er Full-Scan.');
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
      invoiceMatches,
      emberMatches,
      counterAccountOverrides,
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
          if ($('cnt-ember-sub')) $('cnt-ember-sub').textContent = ev.stats.clearedEmberCoOpen > 0
            ? `von ${ev.stats.openEmberCandidates} offenen Bons · ${ev.stats.clearedEmberCoOpen} Kontierung offen`
            : `von ${ev.stats.openEmberCandidates} offenen Bons`;
          if ($('cnt-dup')) $('cnt-dup').textContent = String(ev.stats.skippedDuplicates);
          if ($('cnt-err')) {
            const ignoredSum = (ev.stats.ignoredZero || 0) + (ev.stats.skippedInvalid || 0) + (ev.stats.errors || 0);
            $('cnt-err').textContent = String(ignoredSum);
            if ((ev.stats.errors || 0) > 0) $('cnt-err').className = 'text-lg font-mono font-semibold text-red-400 mt-0.5';
          }
          if ($('cnt-err-sub')) {
            const errPart = (ev.stats.errors || 0) > 0 ? ` · ${ev.stats.errors} Fehler` : '';
            $('cnt-err-sub').textContent = `${ev.stats.ignoredZero || 0}× 0,00 € · ${ev.stats.skippedInvalid || 0} vorgem./ung.${errPart}`;
          }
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
      const neuTotal = (stats.booked || 0) + (stats.clearedEmber || 0) + (stats.clearedInvoices || 0);
      const errText = (stats.errors || 0) > 0 ? ` · <span class="text-red-400">${stats.errors} Fehler</span>` : '';
      const invText = (stats.skippedInvalid || 0) > 0 ? ` · ${stats.skippedInvalid} vorgemerkt/ungültig` : '';
      $('prog-current').innerHTML = stats.aborted
        ? `<span class="text-amber-300 font-medium">⏸ Vorgang angehalten – ${neuTotal} neu importiert, ${stats.skippedDuplicates} Duplikate übersprungen${invText}${errText}.</span>`
        : `<span class="text-emerald-400 font-medium">✓ Verbuchung abgeschlossen: ${neuTotal} neu importiert · ${stats.skippedDuplicates} Duplikate übersprungen${invText}${errText}.</span>`;
    }

    if (!stats.aborted) pendingImport = null;
    unlockControls();
    loadImportCoverage();

    const act = $('prog-actions');
    if (act) {
      act.classList.remove('hidden');
      const coOpenDocs = Array.isArray(stats.clearedEmberCoOpenDocs) ? stats.clearedEmberCoOpenDocs : [];
      const coOpenBox = coOpenDocs.length ? `
        <div class="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <div class="text-xs font-medium text-amber-200">
              ${coOpenDocs.length} abgeglichene${coOpenDocs.length === 1 ? 'r' : ''} Ember-Bon${coOpenDocs.length === 1 ? '' : 's'} mit offener Kontierung (Kostenstelle / Innenauftrag)
            </div>
            <span class="px-2 py-0.5 rounded text-[11px] bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">Kontierung offen</span>
          </div>
          <div class="divide-y divide-amber-500/15 max-h-48 overflow-y-auto">
            ${coOpenDocs.map(d => `
              <div class="py-1.5 flex items-center justify-between gap-2 text-xs">
                <div class="min-w-0 flex items-center gap-2">
                  <span class="font-mono text-zinc-400 shrink-0">${esc(d.date)}</span>
                  <span class="text-zinc-100 truncate">${esc(d.merchant)}</span>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                  <span class="font-mono text-zinc-300">${eur(-Math.abs(d.amount))}</span>
                  <button type="button" data-ember-co-doc="${esc(d.id)}" class="px-2 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-medium transition">Nachkontieren →</button>
                </div>
              </div>
            `).join('')}
          </div>
        </div>` : '';
      act.innerHTML = `
        ${coOpenBox}
        <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800">
          <div class="flex flex-wrap gap-2">
            ${stats.aborted ? `<button id="btn-resume-import" class="${BTN}">Restliche Umsätze weiterbuchen</button>` : ''}
            <button id="btn-goto-journal" class="${stats.aborted ? 'px-3 py-2 text-sm rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200' : BTN}">Zum Buchungsjournal →</button>
            ${coOpenDocs.length > 0 ? `<button id="btn-goto-ember-co" class="bg-amber-600 hover:bg-amber-500 rounded px-3 py-2 text-sm text-white font-medium">${coOpenDocs.length} Ember-Bon${coOpenDocs.length === 1 ? '' : 's'} nachkontieren →</button>` : ''}
            ${stats.unassigned4990 > 0 ? `<button id="btn-goto-4990" class="bg-amber-600 hover:bg-amber-500 rounded px-3 py-2 text-sm text-white font-medium">${stats.unassigned4990} offene Belege (4990) klären →</button>` : ''}
          </div>
          <button id="btn-import-more" class="px-3 py-2 text-sm rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Weitere CSV importieren</button>
        </div>`;

      const openEmberCoDoc = (docId) => {
        if (typeof openDocumentInJournal === 'function') openDocumentInJournal(docId);
        else onImportDoneTx('active');
      };
      act.querySelectorAll('[data-ember-co-doc]').forEach(btn => {
        btn.onclick = () => openEmberCoDoc(btn.dataset.emberCoDoc);
      });
      if ($('btn-goto-ember-co') && coOpenDocs.length) {
        $('btn-goto-ember-co').onclick = () => openEmberCoDoc(coOpenDocs[0].id);
      }
      if ($('btn-resume-import')) $('btn-resume-import').onclick = () => runImport();
      $('btn-goto-journal').onclick = () => onImportDoneTx('active');
      if ($('btn-goto-4990')) {
        $('btn-goto-4990').onclick = () => onImportDoneTx('unassigned');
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

  return { renderImport };
}
