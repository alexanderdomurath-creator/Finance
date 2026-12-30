// timeLedgerModal.js – Erfassung & Verwaltung kalkulatorischer Eigenleistungen (public.time_ledger / ILV)
// Mobile: Bottom Sheet (Single-Column, kompakte Karten) | Desktop: Zweispaltiger Dialog (Formular + Liste side-by-side)
import { confirmDialog } from './confirmDialog.js?v=20261231-005';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const numDe = n => Number(n || 0).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const INPUT = 'bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-sm text-zinc-100 w-full focus:outline-none focus:border-emerald-500/70';
const BTN = 'stash-brand-grad font-semibold rounded-xl px-3.5 py-2 text-sm transition hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed';

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const isMissingTable = err => {
  const m = String(err?.message || err || '');
  return err?.code === '42P01' || err?.code === 'PGRST205' || /time_ledger|does not exist|schema cache/i.test(m);
};

export async function openTimeLedgerModal({
  supabase,
  internalOrder,
  orderName = '',
  defaultCostCenter = '1000',
  primaryCost = 0,
  onNotify = null,
  onChanged = null
}) {
  const notify = onNotify || ((m) => console.log(m));
  const TL = window.FinTimeLedger;
  if (!TL) {
    notify('Eigenleistungsmodul (timeLedger.js) nicht geladen.');
    return;
  }

  let rateConfig = TL.loadRateConfig();
  let entries = [];
  let available = true;
  let loadError = '';
  let editId = null;
  let profileFilter = 'ALL';
  let showRates = false;
  let saving = false;

  const existing = document.getElementById('time-ledger-modal');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'time-ledger-modal';
  overlay.className = 'fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'tl-modal-title');
  document.body.appendChild(overlay);

  const close = () => {
    document.removeEventListener('keydown', onEsc);
    overlay.remove();
  };
  const onEsc = (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      close();
    }
  };
  document.addEventListener('keydown', onEsc);
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) close(); });

  const load = async () => {
    const { data, error } = await supabase
      .from('time_ledger')
      .select('*')
      .eq('internal_order', internalOrder)
      .order('booking_date', { ascending: false })
      .order('created_at', { ascending: false });
    if (error) {
      if (isMissingTable(error)) {
        available = false;
        loadError = error.message || String(error);
        entries = [];
        return;
      }
      throw error;
    }
    available = true;
    entries = data || [];
  };

  const render = () => {
    const editEntry = editId ? entries.find(e => e.id === editId) : null;
    const curProfile = editEntry?.rate_profile || 'OPPORTUNITY';
    const curRate = editEntry != null ? Number(editEntry.hourly_rate) : TL.getDefaultRate(curProfile, rateConfig);
    const curActivity = editEntry?.activity_type || 'PACKEN';
    const isKnownAct = TL.ACTIVITY_TYPES.some(a => a.code === curActivity);
    const curSelectAct = isKnownAct ? curActivity : 'CUSTOM';
    const tc = TL.totalCostReport(primaryCost, entries, internalOrder, { rateProfile: profileFilter });
    const imp = tc.imputed;

    const activityOpts = TL.ACTIVITY_TYPES.map(a =>
      `<option value="${esc(a.code)}" ${curSelectAct === a.code ? 'selected' : ''}>${esc(a.code)} – ${esc(a.description)}</option>`
    ).join('') + `<option value="CUSTOM" ${curSelectAct === 'CUSTOM' ? 'selected' : ''}>Eigene Leistungsart (Freitext)…</option>`;

    const filterBtn = (val, label) => {
      const on = profileFilter === val;
      return `<button type="button" data-tl-filter="${val}" class="px-2.5 py-1 rounded-lg text-[11px] font-medium border transition ${on ? 'bg-indigo-500/20 border-indigo-400/50 text-indigo-200' : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'}">${esc(label)}</button>`;
    };

    const byActHtml = imp.byActivity.length
      ? imp.byActivity.map(a => {
          const share = imp.totalImputed > 0 ? Math.min(100, (a.total / imp.totalImputed) * 100) : 0;
          return `<div class="space-y-0.5">
            <div class="flex items-center justify-between gap-2 text-[11px]">
              <span class="text-zinc-300 truncate">${esc(a.activity_type)} <span class="text-zinc-500">(${numDe(a.hours)} h)</span></span>
              <span class="font-mono text-indigo-300 shrink-0">${eur(a.total)}</span>
            </div>
            <div class="h-1 bg-zinc-900 rounded-full overflow-hidden"><div class="h-full bg-indigo-500/80 rounded-full" style="width:${share.toFixed(1)}%"></div></div>
          </div>`;
        }).join('')
      : '<div class="text-xs text-zinc-500">Noch keine Eigenleistungen erfasst.</div>';

    const entriesHtml = imp.entries.length
      ? imp.entries.map(e => {
          const profBadge = e.rate_profile === 'MARKET_HELPER'
            ? '<span class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-sky-500/15 text-sky-300 border border-sky-500/30">Helfer-Tarif</span>'
            : '<span class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">Opportunität</span>';
          const total = TL.entryTotal(e);
          return `<div class="p-3 rounded-xl bg-zinc-950/80 border border-zinc-800/90 flex flex-col gap-1.5">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="font-mono text-xs text-zinc-400">${esc(e.booking_date)}</span>
                  <span class="font-medium text-xs text-zinc-100">${esc(e.activity_type)}</span>
                  ${profBadge}
                </div>
                <div class="text-[11px] text-zinc-500 mt-0.5">
                  ${numDe(e.hours)} h × ${eur(e.hourly_rate)}/h (Snapshot)${e.cost_center ? ` · KSt ${esc(e.cost_center)}` : ''}
                </div>
                ${e.note ? `<div class="text-[11px] text-zinc-400 mt-0.5 break-words">${esc(e.note)}</div>` : ''}
              </div>
              <div class="text-right shrink-0">
                <div class="font-mono font-semibold text-sm text-indigo-300">${eur(total)}</div>
                <div class="flex gap-1 justify-end mt-1">
                  <button type="button" data-tl-edit="${esc(e.id)}" class="px-2 py-0.5 rounded text-[11px] border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-200">Bearbeiten</button>
                  <button type="button" data-tl-del="${esc(e.id)}" class="px-2 py-0.5 rounded text-[11px] border border-red-900/60 bg-red-950/40 hover:bg-red-900/50 text-red-300">Löschen</button>
                </div>
              </div>
            </div>
          </div>`;
        }).join('')
      : '<div class="p-4 rounded-xl border border-dashed border-zinc-800 text-center text-xs text-zinc-500">Keine Einträge für diesen Filter.</div>';

    const missingHtml = `<div class="p-4 rounded-xl bg-amber-950/40 border border-amber-500/40 text-sm text-amber-200">
      Tabelle <span class="font-mono">public.time_ledger</span> nicht verfügbar (${esc(loadError)}).
      Bitte zuerst <span class="font-mono">supabase/migrations/20261228_time_ledger.sql</span> im Supabase SQL-Editor ausführen.
    </div>`;

    overlay.innerHTML = `
      <div class="bg-zinc-900 border border-zinc-800 rounded-t-2xl sm:rounded-2xl w-full sm:max-w-4xl max-h-[92vh] overflow-y-auto shadow-2xl text-zinc-100">
        <div class="sticky top-0 z-10 bg-zinc-900/95 backdrop-blur border-b border-zinc-800 px-4 sm:px-5 py-3 flex items-center justify-between gap-3">
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <h2 id="tl-modal-title" class="text-base font-semibold text-white">Eigenleistung (ILV / CO)</h2>
              <span class="font-mono text-[11px] px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-zinc-300">${esc(internalOrder)}</span>
            </div>
            <p class="text-xs text-zinc-400 truncate">${esc(orderName || 'Statistischer Innenauftrag')} · strikt getrennt vom Hauptbuch (FI)</p>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button type="button" id="tl-toggle-rates" class="px-2.5 py-1.5 rounded-xl text-xs border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-200">Tarife</button>
            <button type="button" id="tl-close" aria-label="Schließen" class="text-zinc-400 hover:text-white text-xl leading-none px-1.5">✕</button>
          </div>
        </div>

        <div class="p-4 sm:p-5 space-y-4">
          ${showRates ? `
            <div class="p-3.5 rounded-xl bg-zinc-950/90 border border-zinc-800 space-y-2.5">
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-medium text-zinc-200">Default-Verrechnungssätze (€/h)</span>
                <span class="text-[11px] text-zinc-500">Gilt nur für neue Einträge – bestehende Snapshots bleiben unverändert.</span>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
                <label class="text-xs text-zinc-400">Opportunitätskosten (OPPORTUNITY)
                  <input id="tl-cfg-opp" type="number" step="0.50" min="0" value="${esc(rateConfig.OPPORTUNITY)}" class="${INPUT} mt-1 font-mono">
                </label>
                <label class="text-xs text-zinc-400">Helfer-Tarif (MARKET_HELPER)
                  <input id="tl-cfg-mkt" type="number" step="0.50" min="0" value="${esc(rateConfig.MARKET_HELPER)}" class="${INPUT} mt-1 font-mono">
                </label>
                <button type="button" id="tl-cfg-save" class="${BTN}">Tarife speichern</button>
              </div>
            </div>
          ` : ''}

          ${!available ? missingHtml : `
            <!-- Total-Cost-Übersicht (FI & CO visuell getrennt) -->
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div class="p-3 rounded-xl bg-zinc-950/80 border border-emerald-500/30">
                <div class="text-[10px] uppercase tracking-wider text-emerald-400">Primärkosten (FI / Cash)</div>
                <div class="text-lg font-mono font-semibold text-zinc-100 mt-0.5">${eur(tc.primaryCost)}</div>
                <div class="text-[11px] text-zinc-500">Echte Ausgaben lt. Hauptbuch</div>
              </div>
              <div class="p-3 rounded-xl bg-zinc-950/80 border border-indigo-500/35">
                <div class="text-[10px] uppercase tracking-wider text-indigo-300">Eigenleistung (ILV / CO)</div>
                <div class="text-lg font-mono font-semibold text-indigo-200 mt-0.5">${eur(imp.totalImputed)}</div>
                <div class="text-[11px] text-zinc-500">${numDe(imp.hours)} h · ${imp.count} ${imp.count === 1 ? 'Eintrag' : 'Einträge'} (kalkulatorisch)</div>
              </div>
              <div class="p-3 rounded-xl bg-zinc-950/80 border border-zinc-700">
                <div class="text-[10px] uppercase tracking-wider text-zinc-400">Gesamtkosten (Total Cost)</div>
                <div class="text-lg font-mono font-semibold text-white mt-0.5">${eur(tc.totalCost)}</div>
                <div class="text-[11px] text-zinc-500">Make-vs.-Buy-Vergleichswert</div>
              </div>
            </div>

            <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              <!-- Linke Spalte: Erfassung -->
              <form id="tl-form" class="lg:col-span-5 p-3.5 rounded-xl bg-zinc-950/70 border border-zinc-800 space-y-3">
                <div class="flex items-center justify-between">
                  <h3 class="text-sm font-medium text-zinc-100">${editEntry ? 'Eintrag bearbeiten' : 'Eigenleistung erfassen'}</h3>
                  ${editEntry ? '<button type="button" id="tl-cancel-edit" class="text-xs text-zinc-400 hover:text-zinc-200">Abbrechen</button>' : ''}
                </div>

                <div class="grid grid-cols-2 gap-2">
                  <label class="text-xs text-zinc-400">Datum
                    <input id="tl-date" type="date" required value="${esc(editEntry?.booking_date || todayIso())}" class="${INPUT} mt-1">
                  </label>
                  <label class="text-xs text-zinc-400">Kostenstelle (opt.)
                    <input id="tl-cc" type="text" value="${esc(editEntry?.cost_center || defaultCostCenter || '1000')}" placeholder="1000" class="${INPUT} mt-1 font-mono">
                  </label>
                </div>

                <label class="block text-xs text-zinc-400">Leistungsart
                  <select id="tl-act" class="${INPUT} mt-1">${activityOpts}</select>
                </label>
                <label id="tl-act-custom-wrap" class="block text-xs text-zinc-400 ${curSelectAct === 'CUSTOM' ? '' : 'hidden'}">Eigene Leistungsart
                  <input id="tl-act-custom" type="text" value="${esc(isKnownAct ? '' : curActivity)}" placeholder="z. B. SPERRMUELL" class="${INPUT} mt-1 uppercase font-mono">
                </label>

                <div class="space-y-1.5">
                  <div class="text-xs text-zinc-400">Tarifprofil (Snapshot pro Eintrag)</div>
                  <div class="grid grid-cols-2 gap-2">
                    <button type="button" data-tl-profile="OPPORTUNITY" class="p-2 rounded-xl border text-left transition ${curProfile === 'OPPORTUNITY' ? 'bg-indigo-500/15 border-indigo-400/60 text-indigo-100' : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'}">
                      <div class="text-xs font-medium">Opportunität</div>
                      <div class="text-[11px] font-mono text-zinc-400">${eur(rateConfig.OPPORTUNITY)}/h</div>
                    </button>
                    <button type="button" data-tl-profile="MARKET_HELPER" class="p-2 rounded-xl border text-left transition ${curProfile === 'MARKET_HELPER' ? 'bg-sky-500/15 border-sky-400/60 text-sky-100' : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'}">
                      <div class="text-xs font-medium">Helfer-Tarif</div>
                      <div class="text-[11px] font-mono text-zinc-400">${eur(rateConfig.MARKET_HELPER)}/h</div>
                    </button>
                  </div>
                  <input type="hidden" id="tl-profile" value="${esc(curProfile)}">
                </div>

                <div class="grid grid-cols-2 gap-2">
                  <label class="text-xs text-zinc-400">Stunden
                    <input id="tl-hours" type="number" step="0.25" min="0.01" required value="${esc(editEntry?.hours ?? '')}" placeholder="z. B. 3.5" class="${INPUT} mt-1 font-mono">
                  </label>
                  <label class="text-xs text-zinc-400">Verrechnungssatz (€/h)
                    <input id="tl-rate" type="number" step="0.01" min="0" required value="${esc(curRate.toFixed(2))}" class="${INPUT} mt-1 font-mono">
                  </label>
                </div>

                <div class="flex items-center justify-between px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs">
                  <span class="text-zinc-400">Kalkulatorischer Wert</span>
                  <span id="tl-preview" class="font-mono font-semibold text-indigo-300">${eur(editEntry ? TL.entryTotal(editEntry) : 0)}</span>
                </div>

                <label class="block text-xs text-zinc-400">Notiz (optional)
                  <input id="tl-note" type="text" value="${esc(editEntry?.note || '')}" placeholder="z. B. Wohnzimmer & Küche gepackt" class="${INPUT} mt-1">
                </label>

                <button type="submit" id="tl-submit" class="${BTN} w-full" ${saving ? 'disabled' : ''}>${editEntry ? 'Änderungen speichern' : 'Eigenleistung buchen (nur CO)'}</button>
                <p class="text-[10px] text-zinc-500">Wird ausschließlich in <span class="font-mono">time_ledger</span> gespeichert – keine Buchung auf FI-Konten.</p>
              </form>

              <!-- Rechte Spalte: Aufschlüsselung & Einträge -->
              <div class="lg:col-span-7 space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex flex-wrap items-center gap-1.5">
                    ${filterBtn('ALL', `Alle (${entries.length})`)}
                    ${filterBtn('OPPORTUNITY', `Opportunität (${imp.byProfile.OPPORTUNITY.count})`)}
                    ${filterBtn('MARKET_HELPER', `Helfer-Tarif (${imp.byProfile.MARKET_HELPER.count})`)}
                  </div>
                </div>

                <div class="p-3 rounded-xl bg-zinc-950/60 border border-zinc-800/80 space-y-2">
                  <div class="text-[11px] uppercase tracking-wider text-zinc-500">Aufschlüsselung nach Leistungsart</div>
                  ${byActHtml}
                </div>

                <div class="space-y-2 max-h-80 overflow-y-auto pr-0.5">
                  ${entriesHtml}
                </div>
              </div>
            </div>
          `}
        </div>
      </div>`;

    bind();
  };

  const bind = () => {
    const q = sel => overlay.querySelector(sel);
    q('#tl-close')?.addEventListener('click', close);
    q('#tl-toggle-rates')?.addEventListener('click', () => { showRates = !showRates; render(); });
    q('#tl-cfg-save')?.addEventListener('click', () => {
      rateConfig = TL.saveRateConfig({
        OPPORTUNITY: q('#tl-cfg-opp')?.value,
        MARKET_HELPER: q('#tl-cfg-mkt')?.value
      });
      notify(`Tarife gespeichert: Opportunität ${eur(rateConfig.OPPORTUNITY)}/h, Helfer ${eur(rateConfig.MARKET_HELPER)}/h`);
      render();
    });

    if (!available) return;

    const updatePreview = () => {
      const h = parseFloat(String(q('#tl-hours')?.value || '').replace(',', '.'));
      const r = parseFloat(String(q('#tl-rate')?.value || '').replace(',', '.'));
      const pEl = q('#tl-preview');
      if (pEl) pEl.textContent = eur(TL.computeImputed(h, r));
    };

    q('#tl-hours')?.addEventListener('input', updatePreview);
    q('#tl-rate')?.addEventListener('input', updatePreview);
    q('#tl-act')?.addEventListener('change', (ev) => {
      q('#tl-act-custom-wrap')?.classList.toggle('hidden', ev.target.value !== 'CUSTOM');
    });

    overlay.querySelectorAll('[data-tl-profile]').forEach(btn => {
      btn.addEventListener('click', () => {
        const prof = btn.dataset.tlProfile;
        const hidden = q('#tl-profile');
        if (hidden) hidden.value = prof;
        const rateEl = q('#tl-rate');
        if (rateEl) rateEl.value = TL.getDefaultRate(prof, rateConfig).toFixed(2);
        overlay.querySelectorAll('[data-tl-profile]').forEach(b => {
          const on = b.dataset.tlProfile === prof;
          const isMkt = b.dataset.tlProfile === 'MARKET_HELPER';
          b.className = `p-2 rounded-xl border text-left transition ${on
            ? (isMkt ? 'bg-sky-500/15 border-sky-400/60 text-sky-100' : 'bg-indigo-500/15 border-indigo-400/60 text-indigo-100')
            : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'}`;
        });
        updatePreview();
      });
    });

    overlay.querySelectorAll('[data-tl-filter]').forEach(btn => {
      btn.addEventListener('click', () => { profileFilter = btn.dataset.tlFilter; render(); });
    });

    q('#tl-cancel-edit')?.addEventListener('click', () => { editId = null; render(); });

    overlay.querySelectorAll('[data-tl-edit]').forEach(btn => {
      btn.addEventListener('click', () => { editId = btn.dataset.tlEdit; render(); });
    });

    overlay.querySelectorAll('[data-tl-del]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.tlDel;
        const e = entries.find(x => x.id === id);
        if (!e) return;
        const ok = await confirmDialog({
          title: 'Eigenleistung löschen?',
          message: `${e.booking_date} · ${e.activity_type} · ${numDe(e.hours)} h (${eur(TL.entryTotal(e))})\nDer Eintrag wird aus time_ledger entfernt. Das Hauptbuch (FI) bleibt unverändert.`,
          confirmLabel: 'Löschen',
          danger: true
        });
        if (!ok) return;
        const { error } = await supabase.from('time_ledger').delete().eq('id', id);
        if (error) return notify('Löschen fehlgeschlagen: ' + (error.message || error));
        if (editId === id) editId = null;
        await load();
        if (onChanged) onChanged(entries);
        notify('Eigenleistung gelöscht.');
        render();
      });
    });

    q('#tl-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (saving) return;
      const selAct = q('#tl-act')?.value || '';
      const rawActivity = selAct === 'CUSTOM' ? (q('#tl-act-custom')?.value || '') : selAct;
      const res = TL.normalizeEntry({
        booking_date: q('#tl-date')?.value,
        internal_order: internalOrder,
        cost_center: q('#tl-cc')?.value,
        activity_type: rawActivity,
        rate_profile: q('#tl-profile')?.value,
        hours: q('#tl-hours')?.value,
        hourly_rate: q('#tl-rate')?.value,
        note: q('#tl-note')?.value
      }, rateConfig);
      if (!res.ok) return notify(res.error);

      saving = true;
      render();
      try {
        const query = editId
          ? supabase.from('time_ledger').update(res.payload).eq('id', editId).select().single()
          : supabase.from('time_ledger').insert(res.payload).select().single();
        const { error } = await query;
        if (error) throw error;
        const wasEdit = !!editId;
        editId = null;
        await load();
        if (onChanged) onChanged(entries);
        notify(wasEdit ? 'Eigenleistung aktualisiert.' : `Eigenleistung erfasst: ${eur(TL.computeImputed(res.payload.hours, res.payload.hourly_rate))} (nur CO).`);
      } catch (err) {
        notify('Speichern fehlgeschlagen: ' + (err.message || err));
      } finally {
        saving = false;
        render();
      }
    });
  };

  overlay.innerHTML = '<div class="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 text-sm text-zinc-400">Lade Eigenleistungen…</div>';
  try {
    await load();
  } catch (err) {
    available = false;
    loadError = err.message || String(err);
  }
  render();
}