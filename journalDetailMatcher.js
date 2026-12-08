// journalDetailMatcher.js – Detail-Export-Abgleich (PayPal, Amazon, Myprotein, DB, Booking.com) & Sammelbuchung
import { decodeFileSmart } from './importer.js?v=20261208-245';
import { makePicker } from './picker.js?v=20261208-245';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function loadDetailFile(ctx, file) {
  if (!window.FinDetailProviders || !window.Papa) throw new Error('Detail-Abgleichsmodul nicht geladen.');
  const text = await decodeFileSmart(file);
  const { label, mod, parsed } = window.FinDetailProviders.detectAndParse(text, file.name, window.Papa);

  const { data, error } = await ctx.sb
    .from('fin_documents')
    .select(`id, doc_date, posting_date, total_amount, status, source, ember_receipt_id,
      fin_merchants ( id, name, default_account_id ),
      fin_document_items ( id, line_no, account_id, amount, description )`)
    .neq('status', 'reversed')
    .order('posting_date', { ascending: false })
    .limit(1000);
  if (error) throw error;

  // Nur offene Klärungsbelege (1 Bank- + 1 Klärungszeile 4990)
  const open = (data || []).filter(d => {
    const items = d.fin_document_items || [];
    return items.length === 2 && items.some(i => i.account_id === '4990') && items.some(i => ctx.isPaymentAccount(i.account_id));
  });
  const byId = new Map(open.map(d => [d.id, d]));
  const res = mod.matchPayments(parsed.payments, open.map(d => {
    const bank = ctx.findBankItem(d);
    return {
      id: d.id,
      posting_date: d.posting_date,
      amount: Number(bank.amount) || 0,
      text: `${d.fin_merchants?.name || ''} ${bank.description || ''}`
    };
  }));
  ctx.ppBatch = { selected: new Set(), accountId: '', coId: '', accrual: 1, busy: false };
  ctx.ppResult = {
    matches: res.matches.map(m => ({ payment: m.payment, doc: byId.get(m.docId), ambiguous: m.ambiguous })),
    unmatched: res.unmatched,
    skipped: parsed.skipped,
    foreignCurrency: parsed.foreignCurrency,
    label
  };
  ctx.renderList();
  ctx.onNotify(`${res.matches.length} ${label}-Zahlung(en) zugeordnet, ${res.unmatched.length} ohne Treffer.`);
}

export function renderDetailPanel(ctx) {
  const r = ctx.ppResult;
  if (!r) return '';
  const eur = n => `${n >= 0 ? '+' : ''}${n.toFixed(2).replace('.', ',')} €`;
  const withCo = ctx.coAvailable && ctx.hasCoColumn;
  const rows = r.matches.map(m => {
    const p = m.payment, many = p.positions.length > 1;
    const ship = p.shipments > 1 ? ` · ${p.shipments} Lieferungen` : '';
    const bankItem = ctx.findBankItem(m.doc);
    const bankAmt = Number(bankItem?.amount) || 0;
    const displayAmt = (p.noAmount || p.bankAmount != null) && bankAmt ? bankAmt : p.amount;
    const partialNote = (p.bankAmount != null && Math.abs(p.bankAmount - p.amount) > 0.01)
      ? ` · Teilzahlung (Gesamt: ${eur(p.amount)})` : '';
    const amznUrl = p.orderId && window.FinAmazon && (r.label === 'Amazon' || window.FinAmazon.extractOrderNumber(p.orderId))
      ? window.FinAmazon.orderUrl(p.orderId) : '';
    const headPrefix = [p.date || m.doc.posting_date, p.name || p.type].filter(Boolean).join(' · ');
    const orderHtml = p.orderId
      ? (amznUrl
        ? `<a href="${esc(amznUrl)}" target="_blank" rel="noopener noreferrer" class="text-amber-300 hover:text-amber-200 underline decoration-amber-500/40" title="Amazon-Bestellung ${esc(p.orderId)} öffnen">${esc(p.orderId)} ↗</a>`
        : esc(p.orderId))
      : '';
    const titleHtml = [headPrefix ? esc(headPrefix) : '', orderHtml].filter(Boolean).join(' · ');
    const docId = String(m.doc.id);
    const checked = ctx.ppBatch.selected.has(docId);
    return `<div class="pp-row flex items-center justify-between gap-3 py-2 px-2 ${checked ? 'bg-sky-500/10 rounded' : ''}">
      <div class="flex items-start gap-2.5 min-w-0">
        <input type="checkbox" data-doc-id="${esc(docId)}" class="pp-select mt-1 rounded bg-zinc-800 border-zinc-700 text-emerald-500 shrink-0 cursor-pointer" ${checked ? 'checked' : ''} aria-label="Treffer auswählen">
        <div class="min-w-0">
          <div class="text-sm text-zinc-100 truncate">${titleHtml}${esc(ship)}${esc(partialNote)}${many ? ` <span class="text-xs text-zinc-400">(${p.positions.length} Positionen)</span>` : ''}${m.ambiguous ? ' <span class="text-[10px] uppercase bg-amber-500/15 text-amber-300 px-1.5 py-0.5 rounded">mehrdeutig – bitte prüfen</span>' : ''}</div>
          <div class="text-xs text-zinc-400 truncate">${esc(p.positions.map(x => x.description).join(' · '))}</div>
          <div class="text-[11px] text-zinc-500 truncate">Bankumsatz ${esc(m.doc.posting_date)} · ${esc(m.doc.fin_merchants?.name || bankItem.description || '')}</div>
        </div>
      </div>
      <div class="flex items-center gap-3 shrink-0">
        <span class="font-mono text-sm ${displayAmt >= 0 ? 'text-emerald-400' : 'text-zinc-100'}">${eur(displayAmt)}</span>
        <button type="button" data-code="${esc(p.code)}" data-date="${esc(p.date)}" class="pp-split text-xs stash-brand-grad font-semibold px-3 py-1.5 rounded-lg transition hover:opacity-90">Aufteilen</button>
      </div>
    </div>`;
  }).join('');
  const batchBar = r.matches.length ? `<div id="pp-batch-bar" class="mb-2 p-2.5 rounded-lg border border-sky-500/25 bg-zinc-950/60 space-y-2">
    <div class="grid grid-cols-12 gap-2 items-center">
      <label class="col-span-12 sm:col-span-3 flex items-center gap-2 text-xs text-zinc-200 cursor-pointer select-none">
        <input type="checkbox" id="pp-select-all" class="rounded bg-zinc-800 border-zinc-700 text-emerald-500">
        <span id="pp-select-label">Alle wählen</span>
      </label>
      <div id="pp-batch-acc" class="col-span-12 ${withCo ? 'sm:col-span-7' : 'sm:col-span-9'} min-w-0"></div>
      ${withCo ? `<label class="col-span-12 sm:col-span-2 flex items-center sm:justify-end gap-1 text-xs text-zinc-400">auf
        <input id="pp-batch-accrual" type="number" min="1" step="1" value="${Number(ctx.ppBatch.accrual) || 1}" class="w-12 bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1.5 text-xs font-mono text-right text-white">Mon.
      </label>
      <div id="pp-batch-co-slot" class="col-span-12 flex flex-col sm:flex-row sm:flex-wrap gap-1.5 min-w-0">
        <button type="button" id="pp-new-co-btn" class="order-last shrink-0 px-2.5 py-1.5 text-xs rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-emerald-400" title="Kostenstelle, Innenauftrag oder Profit Center neu anlegen">+ Neu</button>
      </div>` : ''}
    </div>
    ${withCo ? ctx.newCoFormHtml('pp-new-co') : ''}
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span id="pp-batch-hint" class="text-[11px] text-zinc-400"></span>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" id="pp-batch-enrich" class="text-xs bg-zinc-800 hover:bg-zinc-700 text-amber-300 border border-amber-500/30 font-medium disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1.5 rounded-xl transition" disabled title="Übernimmt die Artikelnamen als Belegtext direkt auf das Klärungskonto 4990, ohne schon ein Zielkonto zu buchen">Artikelnamen auf 4990 übernehmen (0)</button>
        <button type="button" id="pp-batch-apply" class="text-xs stash-brand-grad font-semibold disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1.5 rounded-xl transition hover:opacity-90" disabled>Ausgewählte buchen (0)</button>
      </div>
    </div>
    <div id="pp-progress" class="hidden space-y-1">
      <div class="flex justify-between text-[11px] text-zinc-400">
        <span id="pp-progress-label">Wird gebucht…</span>
        <span id="pp-progress-pct" class="font-mono">0 %</span>
      </div>
      <div class="w-full h-2 bg-zinc-900 border border-zinc-800 rounded-full overflow-hidden">
        <div id="pp-progress-bar" class="h-full bg-emerald-500 transition-all duration-150" style="width: 0%"></div>
      </div>
    </div>
  </div>` : '';
  return `<div class="mb-4 border border-sky-500/30 bg-sky-500/5 rounded-xl p-3">
    <div class="flex justify-between items-center mb-2">
      <span class="text-sm font-medium text-sky-300">${esc(r.label)}-Details: ${r.matches.length} Treffer · ${r.unmatched.length} ohne offenen Bankumsatz</span>
      <button type="button" id="pp-close" class="text-xs text-zinc-400 hover:text-white px-2 py-1">Schließen</button>
    </div>
    ${batchBar}
    <div class="divide-y divide-zinc-800/80">${rows || '<p class="text-sm text-zinc-400 py-2">Keine Zahlung konnte einem offenen Klärungsumsatz (4990) zugeordnet werden.</p>'}</div>
    ${r.unmatched.length ? `<details class="mt-2 text-xs text-zinc-400"><summary class="cursor-pointer">Ohne Treffer (${r.unmatched.length})</summary>
      <ul class="mt-1 space-y-0.5">${r.unmatched.map(p => {
        const u = p.orderId && window.FinAmazon && (r.label === 'Amazon' || window.FinAmazon.extractOrderNumber(p.orderId))
          ? window.FinAmazon.orderUrl(p.orderId) : '';
        const oid = u ? ` · <a href="${esc(u)}" target="_blank" rel="noopener noreferrer" class="text-amber-300 hover:text-amber-200 underline decoration-amber-500/40">${esc(p.orderId)} ↗</a>` : '';
        return `<li>${esc(p.date)} · ${esc(p.description || p.name)}${oid} · ${eur(p.amount)}</li>`;
      }).join('')}</ul></details>` : ''}
    <p class="mt-2 text-[11px] text-zinc-500">Nicht berücksichtigt: ${r.skipped} Zeilen (Umrechnung, Ausstehendes, Storniertes, Einbehalte …)${r.foreignCurrency ? `, ${r.foreignCurrency} Zahlung(en) in Fremdwährung` : ''}.</p>
  </div>`;
}

export function mountDetailBatchBar(ctx) {
  const bar = ctx.container?.querySelector('#pp-batch-bar');
  if (!bar || !ctx.ppResult?.matches.length) return;
  const matches = ctx.ppResult.matches;
  const validIds = new Set(matches.map(m => String(m.doc.id)));
  for (const id of [...ctx.ppBatch.selected]) {
    if (!validIds.has(id)) ctx.ppBatch.selected.delete(id);
  }

  const summaryIds = ctx.getSummaryIds();
  const pickValidAcc = sg => (sg && ctx.accounts.some(a => a.id === sg.account_id) && !summaryIds.has(sg.account_id) && sg.account_id !== '4990' ? sg.account_id : '');
  const suggestFor = (m, desc) => (window.FinRules && ctx.hasRules
    ? pickValidAcc(window.FinRules.suggest(`${m.doc.fin_merchants?.name || ''} ${desc || ''}`, ctx.rules))
    : '');

  const withCo = ctx.coAvailable && ctx.hasCoColumn;
  const accOpts = [{ value: '', label: ctx.hasRules ? 'Konto (oder per Regel)…' : 'Konto wählen…' }]
    .concat(ctx.groupedAccountOptions({ exclude: ['4990'] }));
  const aPicker = makePicker({ cls: 'pp-batch-account', options: accOpts, value: ctx.ppBatch.accountId, wrapCls: `col-span-12 ${withCo ? 'sm:col-span-7' : 'sm:col-span-9'} min-w-0`, btnCls: 'text-xs text-white' });
  bar.querySelector('#pp-batch-acc')?.replaceWith(aPicker);
  aPicker.addEventListener('change', e => { ctx.ppBatch.accountId = e.target.value; updateUi(); });

  if (withCo) {
    const coSlot = bar.querySelector('#pp-batch-co-slot');
    const coCtrl = coSlot ? ctx.mountCoTriplePickers(coSlot, {
      coId: ctx.ppBatch.coId,
      onChange: id => { ctx.ppBatch.coId = id; updateUi(); }
    }) : null;
    ctx.bindNewCoForm(bar.querySelector('.pp-new-co'), bar.querySelector('#pp-new-co-btn'), {
      onCreated: co => {
        ctx.ppBatch.coId = co.id;
        coCtrl?.setCoId(co.id);
        updateUi();
      }
    });
    bar.querySelector('#pp-batch-accrual')?.addEventListener('input', e => {
      ctx.ppBatch.accrual = Math.max(1, parseInt(e.target.value, 10) || 1);
    });
  }

  const selectAllEl = bar.querySelector('#pp-select-all');
  const selectLbl = bar.querySelector('#pp-select-label');
  const hintEl = bar.querySelector('#pp-batch-hint');
  const enrichBtn = bar.querySelector('#pp-batch-enrich');
  const applyBtn = bar.querySelector('#pp-batch-apply');
  const eur = n => `${n >= 0 ? '+' : ''}${n.toFixed(2).replace('.', ',')} €`;

  const updateUi = () => {
    const selMatches = matches.filter(m => ctx.ppBatch.selected.has(String(m.doc.id)));
    const n = selMatches.length;
    if (selectAllEl) {
      selectAllEl.checked = n > 0 && n === matches.length;
      selectAllEl.indeterminate = n > 0 && n < matches.length;
    }
    if (selectLbl) selectLbl.textContent = n ? `${n} von ${matches.length} gewählt` : 'Alle wählen';

    let missingRule = 0;
    let sum = 0;
    for (const m of selMatches) {
      const bankAmt = Number(ctx.findBankItem(m.doc)?.amount) || 0;
      sum += bankAmt;
      if (!ctx.ppBatch.accountId) {
        const p = m.payment;
        if (p.positions.length > 1 && !p.unsplit) {
          if (p.positions.some(pos => !suggestFor(m, pos.description))) missingRule++;
        } else {
          const desc = p.positions.map(x => x.description).filter(Boolean).join(' · ') || p.name || '';
          if (!suggestFor(m, desc)) missingRule++;
        }
      }
    }

    if (hintEl) {
      if (!n) {
        hintEl.textContent = 'Treffer anhaken, um mehrere Positionen gemeinsam einem Konto / Auftrag zuzuordnen.';
        hintEl.className = 'text-[11px] text-zinc-400';
      } else if (!ctx.ppBatch.accountId && missingRule > 0) {
        hintEl.textContent = `${n} gewählt (${eur(sum)}) · Für ${missingRule} Position(en) greift keine Regel – bitte Konto wählen.`;
        hintEl.className = 'text-[11px] text-amber-300';
      } else {
        hintEl.textContent = `${n} gewählt · Summe ${eur(sum)}${!ctx.ppBatch.accountId ? ' · Konto per Regel' : ''}`;
        hintEl.className = 'text-[11px] text-zinc-300';
      }
    }

    if (enrichBtn) {
      enrichBtn.textContent = ctx.ppBatch.busy ? 'Übernehme…' : `Artikelnamen auf 4990 übernehmen (${n})`;
      enrichBtn.disabled = ctx.ppBatch.busy || n === 0;
    }
    if (applyBtn) {
      applyBtn.textContent = ctx.ppBatch.busy ? 'Buche…' : `Ausgewählte buchen (${n})`;
      applyBtn.disabled = ctx.ppBatch.busy || n === 0 || (!ctx.ppBatch.accountId && missingRule > 0);
    }
  };

  selectAllEl?.addEventListener('change', e => {
    if (ctx.ppBatch.busy) return;
    const checked = e.target.checked;
    for (const m of matches) {
      const id = String(m.doc.id);
      if (checked) ctx.ppBatch.selected.add(id);
      else ctx.ppBatch.selected.delete(id);
    }
    ctx.container.querySelectorAll('.pp-select').forEach(cb => {
      cb.checked = checked;
      cb.closest('.pp-row')?.classList.toggle('bg-sky-500/10', checked);
      cb.closest('.pp-row')?.classList.toggle('rounded', checked);
    });
    updateUi();
  });

  ctx.container.querySelectorAll('.pp-select').forEach(cb => cb.addEventListener('change', e => {
    if (ctx.ppBatch.busy) { e.target.checked = !e.target.checked; return; }
    const id = String(e.target.dataset.docId || '');
    if (e.target.checked) ctx.ppBatch.selected.add(id);
    else ctx.ppBatch.selected.delete(id);
    e.target.closest('.pp-row')?.classList.toggle('bg-sky-500/10', e.target.checked);
    e.target.closest('.pp-row')?.classList.toggle('rounded', e.target.checked);
    updateUi();
  }));

  enrichBtn?.addEventListener('click', () => {
    applyDetailBatch(ctx, suggestFor, { enrichOnly: true }).catch(e => {
      ctx.ppBatch.busy = false;
      ctx.onNotify('Übernahme auf 4990 fehlgeschlagen: ' + (e.message || e));
      ctx.renderList();
    });
  });

  applyBtn?.addEventListener('click', () => {
    applyDetailBatch(ctx, suggestFor).catch(e => {
      ctx.ppBatch.busy = false;
      ctx.onNotify('Sammelbuchung fehlgeschlagen: ' + (e.message || e));
      ctx.renderList();
    });
  });

  updateUi();
}

function buildBankDescription(bankItem, payment) {
  const orig = String(bankItem?.description || '').trim();
  const base = (orig && orig !== 'Split-Buchung Bankseite') ? orig : '';
  const oid = payment?.orderId ? String(payment.orderId).trim() : '';
  if (!oid) return base || 'Split-Buchung Bankseite';
  if (base.toUpperCase().includes(oid.toUpperCase())) return base;
  return base ? `${base} · ${oid}` : oid;
}

export async function applyDetailBatch(ctx, suggestFor, { enrichOnly = false } = {}) {
  if (ctx.ppBatch.busy || !ctx.ppResult?.matches.length) return;
  const selMatches = ctx.ppResult.matches.filter(m => ctx.ppBatch.selected.has(String(m.doc.id)));
  if (!selMatches.length) return;

  ctx.ppBatch.busy = true;
  const enrichBtn = ctx.container?.querySelector('#pp-batch-enrich');
  const applyBtn = ctx.container?.querySelector('#pp-batch-apply');
  const progWrap = ctx.container?.querySelector('#pp-progress');
  const progLbl = ctx.container?.querySelector('#pp-progress-label');
  const progPct = ctx.container?.querySelector('#pp-progress-pct');
  const progBar = ctx.container?.querySelector('#pp-progress-bar');
  const total = selMatches.length;
  const setProgress = (done, label) => {
    const pct = total ? Math.round((done / total) * 100) : 0;
    if (progWrap) progWrap.classList.remove('hidden');
    if (progLbl) progLbl.textContent = label;
    if (progPct) progPct.textContent = `${pct} %`;
    if (progBar) progBar.style.width = `${pct}%`;
    if (enrichBtn) enrichBtn.disabled = true;
    if (applyBtn) {
      applyBtn.disabled = true;
      applyBtn.textContent = `Buche ${done}/${total}…`;
    }
  };
  setProgress(0, enrichOnly ? `Übernehme Artikelnamen für ${total} Beleg(e)…` : `Buche ${total} Beleg(e)…`);

  const coId = (!enrichOnly && ctx.coAvailable && ctx.hasCoColumn && ctx.ppBatch.coId) ? ctx.ppBatch.coId : null;
  const accrual = (!enrichOnly && ctx.coAvailable && ctx.hasCoColumn) ? (Math.max(1, parseInt(ctx.ppBatch.accrual, 10) || 1)) : 1;
  let booked = 0, skipped = 0, done = 0;
  const learnRows = new Map();
  const batchNewDocIds = [];
  const batchRevertedSnaps = [];

  for (const m of selMatches) {
    const freshDoc = ctx.rawDocuments.find(d => d.id === m.doc.id) || m.doc;
    if (freshDoc.status === 'reversed') {
      ctx.ppResult.matches = ctx.ppResult.matches.filter(x => x.doc.id !== m.doc.id);
      ctx.ppBatch.selected.delete(String(m.doc.id));
      skipped++;
      done++;
      setProgress(done, `Beleg ${done} / ${total} verarbeitet…`);
      continue;
    }
    const bankItem = ctx.findBankItem(freshDoc);
    const bankAmt = Number(bankItem?.amount) || 0;
    const sign = bankAmt < 0 ? 1 : -1;
    const p = m.payment;
    const fallbackDesc = (freshDoc.fin_document_items || []).find(i => i.account_id === '4990')?.description
      || bankItem?.description || '';
    const bankDescription = buildBankDescription(bankItem, p);
    let splits = [];

    if (p.positions.length > 1 && !p.unsplit) {
      splits = p.positions.map(pos => {
        const desc = (pos.description || '').trim() || fallbackDesc;
        const acc = enrichOnly ? '4990' : (ctx.ppBatch.accountId || suggestFor(m, desc));
        return {
          account_id: acc,
          amount: sign * Math.abs(Number(pos.amount) || 0),
          description: desc,
          cost_object_id: coId,
          accrual_months: accrual
        };
      });
      const sum = splits.reduce((s, x) => s + x.amount, 0);
      if (enrichOnly && Math.abs(sum + bankAmt) > 0.01) {
        const joined = p.positions.map(x => x.description).filter(Boolean).join(' · ') || p.description || fallbackDesc;
        splits = [{
          account_id: '4990',
          amount: sign * Math.abs(bankAmt),
          description: joined,
          cost_object_id: null,
          accrual_months: 1
        }];
      } else if (splits.some(s => !s.account_id) || Math.abs(sum + bankAmt) > 0.01) {
        skipped++;
        done++;
        setProgress(done, `Beleg ${done} / ${total} verarbeitet…`);
        continue;
      }
    } else {
      const desc = p.positions.map(x => x.description).filter(Boolean).join(' · ') || p.description || fallbackDesc;
      const acc = enrichOnly ? '4990' : (ctx.ppBatch.accountId || suggestFor(m, desc));
      if (!acc) {
        skipped++;
        done++;
        setProgress(done, `Beleg ${done} / ${total} verarbeitet…`);
        continue;
      }
      splits = [{
        account_id: acc,
        amount: sign * Math.abs(bankAmt),
        description: desc,
        cost_object_id: coId,
        accrual_months: accrual
      }];
    }

    try {
      const snap = ctx.snapshotDoc(freshDoc, freshDoc.id);
      const newDocId = await ctx.ledger.reclassifyOrSplitDocument(
        freshDoc.id,
        bankItem.account_id,
        bankAmt,
        splits,
        { notes: freshDoc.notes, preserveOpen: enrichOnly, bankDescription }
      );
      if (newDocId) batchNewDocIds.push(newDocId);
      if (snap) batchRevertedSnaps.push(snap);
      if (!enrichOnly) ctx.recordRecentInternalOrders(splits.map(sp => sp.cost_object_id));
      booked++;
      ctx.ppResult.matches = ctx.ppResult.matches.filter(x => x.doc.id !== freshDoc.id);
      ctx.ppBatch.selected.delete(String(freshDoc.id));
      if (!enrichOnly && ctx.hasRules && window.FinRules) {
        for (const sp of splits) {
          if (!sp.account_id || sp.account_id === '4990') continue;
          for (const r of window.FinRules.learn(sp.description, sp.account_id, ctx.rules)) {
            learnRows.set(r.keyword + '|' + r.account_id, r);
          }
        }
      }
    } catch (e) {
      if (/^Beleg gebucht|^Beleg wurde bereits storniert|^Beleg wird bereits umgebucht/i.test(e.message || '')) {
        ctx.ppResult.matches = ctx.ppResult.matches.filter(x => x.doc.id !== freshDoc.id);
        ctx.ppBatch.selected.delete(String(freshDoc.id));
        skipped++;
      } else {
        throw e;
      }
    }
    done++;
    setProgress(done, `Beleg ${done} / ${total} verarbeitet…`);
  }

  if (learnRows.size) {
    setProgress(total, 'Aktualisiere Stichwortregeln…');
    try { await ctx.saveRuleRows([...learnRows.values()]); }
    catch (e) { console.warn('Regeln lernen fehlgeschlagen:', e); }
  }

  setProgress(total, 'Ansicht wird aktualisiert…');
  ctx.ppBatch.busy = false;
  if (batchRevertedSnaps.length) {
    ctx.pushUndo({
      label: batchRevertedSnaps.length === 1 ? 'Beleg umgebucht' : `${batchRevertedSnaps.length} Belege umgebucht`,
      reverseDocIds: batchNewDocIds,
      recreateDocs: batchRevertedSnaps
    });
  }
  ctx.onNotify(`${booked} Beleg(e) gebucht${skipped ? `, ${skipped} übersprungen (bitte einzeln prüfen)` : ''}.`);
  await ctx.refresh();
}
