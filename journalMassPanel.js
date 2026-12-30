// journalMassPanel.js – Massenzuordnung im Buchungsjournal nach Händler, Quellkonto, Zeitraum und Verwendungszweck
import { confirmDialog } from './confirmDialog.js?v=20261230-024';
import { makePicker } from './picker.js?v=20261230-024';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function loadMassMerchants(ctx) {
  if (ctx.mass.merchants) return;
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await ctx.sb.from('fin_merchants')
      .select('id, name')
      .order('name')
      .order('id')
      .range(from, from + 999);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  ctx.mass.merchants = rows;
}

export async function fetchMassItems(ctx, { merchantIds, sourceAccountIds, purposeFilter, dateFrom, dateTo }) {
  const coCol = ctx.hasCoColumn ? ', cost_object_id, accrual_months' : '';
  const mIds = (merchantIds || []).filter(Boolean);
  const srcAccIds = (sourceAccountIds || []).map(String).filter(Boolean);
  const srcAccSet = srcAccIds.length ? new Set(srcAccIds) : null;
  const q = String(purposeFilter || '').trim().toLowerCase();
  const df = String(dateFrom || '').trim();
  const dt = String(dateTo || '').trim();
  const applyDateRange = (query) => {
    if (df) query = query.gte('posting_date', df);
    if (dt) query = query.lte('posting_date', dt);
    return query;
  };
  const docs = [];
  if (mIds.length) {
    for (let i = 0; i < mIds.length; i += 100) {
      const chunk = mIds.slice(i, i + 100);
      for (let from = 0; ; from += 500) {
        const { data, error } = await applyDateRange(
          ctx.sb.from('fin_documents')
            .select(`id, doc_date, posting_date, total_amount, status, source, ember_receipt_id, merchant_id, fin_document_items ( id, line_no, account_id, amount, description${coCol} )`)
            .in('merchant_id', chunk).neq('status', 'reversed')
        ).order('id').range(from, from + 499);
        if (error) throw error;
        docs.push(...(data || []));
        if (!data || data.length < 500) break;
      }
    }
  } else if (q.length >= 2) {
    const { data: matchRows, error: mErr } = await ctx.sb.from('fin_document_items')
      .select('document_id').ilike('description', `%${q}%`).limit(5000);
    if (mErr) throw mErr;
    const docIds = [...new Set((matchRows || []).map(r => r.document_id).filter(Boolean))];
    for (let i = 0; i < docIds.length; i += 200) {
      const { data, error } = await applyDateRange(
        ctx.sb.from('fin_documents')
          .select(`id, doc_date, posting_date, total_amount, status, source, ember_receipt_id, merchant_id, fin_document_items ( id, line_no, account_id, amount, description${coCol} )`)
          .in('id', docIds.slice(i, i + 200)).neq('status', 'reversed')
      );
      if (error) throw error;
      docs.push(...(data || []));
    }
  } else if (srcAccIds.length) {
    const docIdSet = new Set();
    for (let from = 0; ; from += 5000) {
      const { data: matchRows, error: mErr } = await ctx.sb.from('fin_document_items')
        .select('document_id').in('account_id', srcAccIds).order('document_id').range(from, from + 4999);
      if (mErr) throw mErr;
      for (const r of (matchRows || [])) {
        if (r.document_id) docIdSet.add(r.document_id);
      }
      if (!matchRows || matchRows.length < 5000) break;
    }
    const docIds = [...docIdSet];
    for (let i = 0; i < docIds.length; i += 200) {
      const { data, error } = await applyDateRange(
        ctx.sb.from('fin_documents')
          .select(`id, doc_date, posting_date, total_amount, status, source, ember_receipt_id, merchant_id, fin_document_items ( id, line_no, account_id, amount, description${coCol} )`)
          .in('id', docIds.slice(i, i + 200)).neq('status', 'reversed')
      );
      if (error) throw error;
      docs.push(...(data || []));
    }
  } else if (df || dt) {
    for (let from = 0; ; from += 500) {
      const { data, error } = await applyDateRange(
        ctx.sb.from('fin_documents')
          .select(`id, doc_date, posting_date, total_amount, status, source, ember_receipt_id, merchant_id, fin_document_items ( id, line_no, account_id, amount, description${coCol} )`)
          .neq('status', 'reversed')
      ).order('id').range(from, from + 499);
      if (error) throw error;
      docs.push(...(data || []));
      if (!data || data.length < 500) break;
    }
  }

  const items = [];
  const docsById = new Map();
  for (const d of docs) {
    if (window.FinPrivacy?.isVapeHidden() && window.FinPrivacy?.isVapeDoc(d)) continue;
    const docDate = String(d.posting_date || '').slice(0, 10);
    if (df && (!docDate || docDate < df)) continue;
    if (dt && (!docDate || docDate > dt)) continue;
    const docItems = [...(d.fin_document_items || [])].sort((a, b) => (a.line_no || 0) - (b.line_no || 0));
    const bankItem = ctx.findBankItem({ fin_document_items: docItems });
    const counterItems = docItems.filter(i => i.id !== bankItem.id);
    if (!counterItems.length) continue;
    const bankDesc = (bankItem.description || '').toLowerCase();
    const bankAccMatch = Boolean(srcAccSet && srcAccSet.has(String(bankItem.account_id)));
    const matched = counterItems.filter(i => {
      if (srcAccSet && !srcAccSet.has(String(i.account_id)) && !bankAccMatch) return false;
      if (q && !(i.description || '').toLowerCase().includes(q) && !bankDesc.includes(q)) return false;
      return true;
    });
    if (!matched.length) continue;
    docsById.set(d.id, { id: d.id, doc: d, bankItem, counterItems });
    for (const it of matched) items.push({ ...it, docId: d.id });
  }
  return { items, docs: docsById.size, docsById };
}

export function mountMassPanel(ctx) {
  const host = ctx.container.querySelector('#mass-panel');
  if (!host) return;
  const m = ctx.mass;
  const withCo = ctx.coAvailable && ctx.hasCoColumn;
  const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
  host.className = 'mb-4 p-3 rounded-lg border border-sky-900/60 bg-sky-950/20 space-y-2';
  host.innerHTML = `
    <div class="flex justify-between items-center gap-2">
      <span class="text-sm font-medium text-sky-200">Massenzuordnung nach Händler / Konto / Verwendungszweck</span>
      <button type="button" id="mass-close" class="text-xs text-zinc-400 hover:text-white">Schließen</button>
    </div>
    <div class="grid grid-cols-12 gap-2 items-center">
      <div id="mass-m" class="col-span-12 sm:col-span-4 min-w-0"></div>
      <div id="mass-src-a" class="col-span-12 sm:col-span-4 min-w-0"></div>
      <input id="mass-purpose" type="text" value="${esc(m.purposeFilter)}" placeholder="Verwendungszweck enthält… (optional)" class="col-span-12 sm:col-span-4 bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 text-xs text-white placeholder-zinc-500">
      <div class="col-span-12 sm:col-span-6 flex items-center gap-2 min-w-0">
        <span class="text-xs text-zinc-400 shrink-0">Zeitraum:</span>
        <input id="mass-date-from" type="date" aria-label="Datum von" value="${esc(m.dateFrom)}" class="flex-1 min-w-0 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs text-white">
        <span class="text-xs text-zinc-500">–</span>
        <input id="mass-date-to" type="date" aria-label="Datum bis" value="${esc(m.dateTo)}" class="flex-1 min-w-0 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs text-white">
      </div>
      <div class="hidden sm:block sm:col-span-6"></div>
      <div id="mass-a" class="col-span-12 ${withCo ? 'sm:col-span-10' : ''} min-w-0"></div>
      ${withCo ? `<label class="col-span-12 sm:col-span-2 flex items-center sm:justify-end gap-1.5 text-xs text-zinc-400">auf
        <input id="mass-accrual" type="number" min="1" step="1" value="${Number(m.accrual) || 1}" class="w-14 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs font-mono text-right text-white">Mon.
      </label>
      <div id="mass-c-slot" class="col-span-12 flex flex-col sm:flex-row sm:flex-wrap gap-1.5 min-w-0">
        <button type="button" id="mass-new-co-btn" class="order-last shrink-0 px-2.5 py-1.5 text-xs rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-emerald-400" title="Kostenstelle, Innenauftrag oder Profit Center neu anlegen">+ Neu</button>
      </div>
      ${ctx.newCoFormHtml('mass-new-co col-span-12')}` : ''}
    </div>
    <label class="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer"><input id="mass-overwrite" type="checkbox" class="rounded bg-zinc-800 border-zinc-700 text-emerald-500" ${m.overwrite ? 'checked' : ''}>Bereits zugeordnete / kontierte Positionen überschreiben</label>
    <label class="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer"><input id="mass-default" type="checkbox" class="rounded bg-zinc-800 border-zinc-700 text-emerald-500" ${m.setDefault ? 'checked' : ''}>Als Standard / Regel für künftige Importe merken</label>
    <div id="mass-preview" class="text-xs text-zinc-400"></div>
    <div id="mass-progress" class="hidden space-y-1">
      <div class="flex justify-between text-[11px] text-zinc-400">
        <span id="mass-progress-label">Wird zugeordnet…</span>
        <span id="mass-progress-pct" class="font-mono">0 %</span>
      </div>
      <div class="w-full h-2 bg-zinc-900 border border-zinc-800 rounded-full overflow-hidden">
        <div id="mass-progress-bar" class="h-full bg-emerald-500 transition-all duration-150" style="width: 0%"></div>
      </div>
    </div>
    <div class="flex justify-end"><button type="button" id="mass-apply" class="px-3 py-1.5 text-xs rounded-xl stash-brand-grad font-semibold transition hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed" disabled>Zuordnen</button></div>`;
  const q = sel => host.querySelector(sel);

  const R = window.FinReport;
  const isExpenseAfter = (it, accIds) => {
    const effId = (m.accountId && accIds.has(it.id)) ? m.accountId : it.account_id;
    const acc = ctx.accounts.find(a => String(a.id) === String(effId)) || { id: effId };
    return R.classify(acc) === 'expense';
  };
  const targets = () => {
    const p = m.preview;
    if (!p) return { acc: [], co: [] };
    const srcAccSet = m.sourceAccountIds.length ? new Set(m.sourceAccountIds.map(String)) : null;
    const acc = m.accountId
      ? p.items.filter(i => (m.overwrite || (srcAccSet && srcAccSet.has(String(i.account_id))))
          ? String(i.account_id) !== String(m.accountId)
          : String(i.account_id) === '4990')
      : [];
    const accIds = new Set(acc.map(i => i.id));
    const co = (withCo && m.coId)
      ? p.items.filter(i => isExpenseAfter(i, accIds) && (m.overwrite ? String(i.cost_object_id || '') !== String(m.coId || '') : !i.cost_object_id))
      : [];
    const sameAcc = (m.overwrite && m.accountId)
      ? p.items.filter(i => String(i.account_id) === String(m.accountId)).length
      : 0;
    const sameCo = (m.overwrite && withCo && m.coId)
      ? p.items.filter(i => isExpenseAfter(i, accIds) && String(i.cost_object_id || '') === String(m.coId || '')).length
      : 0;
    return { acc, co, sameAcc, sameCo };
  };
  const hasSource = () => Boolean(m.merchantIds.length || m.sourceAccountIds.length || m.purposeFilter.trim().length >= 2 || m.dateFrom || m.dateTo);
  const updatePreview = () => {
    const el = q('#mass-preview'), btn = q('#mass-apply');
    const p = m.preview;
    btn.disabled = true;
    const hasTarget = Boolean(m.accountId || (withCo && m.coId));
    if (!hasSource() || !hasTarget) {
      el.textContent = withCo
        ? 'Händler, Quellkonto, Zeitraum und/oder Verwendungszweck (min. 2 Zeichen) sowie Zielkonto und/oder Kontierungsobjekt wählen.'
        : 'Händler, Quellkonto, Zeitraum und/oder Verwendungszweck (min. 2 Zeichen) sowie Zielkonto wählen.';
      return;
    }
    if (!p) { el.textContent = 'Lade Positionen…'; return; }
    if (p.error) { el.innerHTML = `<span class="text-amber-400">${esc(p.error)}</span>`; return; }
    const t = targets();
    const parts = [`${p.items.length} Position${p.items.length === 1 ? '' : 'en'} in ${p.docs} Beleg${p.docs === 1 ? '' : 'en'}`];
    if (m.accountId) {
      const open4990 = p.items.filter(i => String(i.account_id) === '4990').length;
      const accDocs = new Set(t.acc.map(i => i.docId)).size;
      const accSum = t.acc.reduce((a, i) => a + Number(i.amount || 0), 0);
      const sameAccHint = (m.overwrite && t.sameAcc > 0) ? ` <span class="text-zinc-500">(${t.sameAcc} bereits auf ${esc(m.accountId)})</span>` : '';
      parts.push(`davon ${open4990} auf 4990 → <b class="text-zinc-200">${t.acc.length} in ${accDocs} Beleg${accDocs === 1 ? '' : 'en'} auf Konto ${esc(m.accountId)} (${eur(accSum)})</b>${sameAccHint}`);
    }
    if (withCo && m.coId) {
      const coded = p.items.filter(i => i.cost_object_id).length;
      const co = ctx.costObjects.find(c => c.id === m.coId);
      const coSum = t.co.reduce((a, i) => a + Number(i.amount || 0), 0);
      const sameCoHint = (m.overwrite && t.sameCo > 0) ? ` <span class="text-zinc-500">(${t.sameCo} bereits identisch kontiert)</span>` : '';
      parts.push(`davon ${coded} kontiert → <b class="text-zinc-200">${t.co.length} auf ${esc(co?.code || '')} (${eur(coSum)})</b>${sameCoHint}`);
    }
    el.innerHTML = parts.join(' · ') + '.';
    btn.disabled = !(t.acc.length || t.co.length || m.setDefault);
  };
  const loadPreview = async () => {
    const token = ++m.token;
    m.preview = null;
    updatePreview();
    if (!hasSource()) return;
    try {
      const r = await fetchMassItems(ctx, { merchantIds: m.merchantIds, sourceAccountIds: m.sourceAccountIds, purposeFilter: m.purposeFilter, dateFrom: m.dateFrom, dateTo: m.dateTo });
      if (token === m.token) { m.preview = r; updatePreview(); }
    } catch (e) {
      if (token === m.token) { m.preview = { error: 'Laden fehlgeschlagen: ' + (e.message || e), items: [], docs: 0, docsById: new Map() }; updatePreview(); }
    }
  };

  let purposeTimer = null;
  q('#mass-close').addEventListener('click', () => { m.open = false; ctx.renderList(); });
  q('#mass-purpose').addEventListener('input', e => {
    m.purposeFilter = e.target.value;
    clearTimeout(purposeTimer);
    purposeTimer = setTimeout(() => loadPreview(), 250);
  });
  q('#mass-date-from').addEventListener('change', e => { m.dateFrom = e.target.value; loadPreview(); });
  q('#mass-date-to').addEventListener('change', e => { m.dateTo = e.target.value; loadPreview(); });
  q('#mass-accrual')?.addEventListener('input', e => { m.accrual = Math.max(1, parseInt(e.target.value, 10) || 1); });
  q('#mass-overwrite').addEventListener('change', e => { m.overwrite = e.target.checked; updatePreview(); });
  q('#mass-default').addEventListener('change', e => { m.setDefault = e.target.checked; updatePreview(); });

  const selectableAccounts = ctx.groupedAccountOptions();
  const srcAccPicker = makePicker({ cls: 'mass-src-account', options: selectableAccounts, value: m.sourceAccountIds, placeholder: 'Alle Quellkonten (optional)…', wrapCls: 'col-span-12 sm:col-span-4 min-w-0', btnCls: 'text-xs text-white', multi: true });
  q('#mass-src-a').replaceWith(srcAccPicker);
  srcAccPicker.addEventListener('change', () => { m.sourceAccountIds = srcAccPicker.getValues(); loadPreview(); });

  const accOpts = [{ value: '', label: withCo ? 'Zielkonto wählen (optional)…' : 'Zielkonto wählen…' }].concat(selectableAccounts);
  const aPicker = makePicker({ cls: 'mass-account', options: accOpts, value: m.accountId, wrapCls: `col-span-12 ${withCo ? 'sm:col-span-10' : ''} min-w-0`, btnCls: 'text-xs text-white' });
  q('#mass-a').replaceWith(aPicker);
  aPicker.addEventListener('change', e => { m.accountId = e.target.value; updatePreview(); });

  if (withCo) {
    const coSlot = host.querySelector('#mass-c-slot');
    const coCtrl = coSlot ? ctx.mountCoTriplePickers(coSlot, {
      coId: m.coId,
      onChange: id => { m.coId = id; updatePreview(); }
    }) : null;
    ctx.bindNewCoForm(host.querySelector('.mass-new-co'), host.querySelector('#mass-new-co-btn'), {
      onCreated: co => {
        m.coId = co.id;
        coCtrl?.setCoId(co.id);
        updatePreview();
      }
    });
  }

  const mountMerchants = () => {
    const opts = (m.merchants || []).map(x => ({ value: x.id, label: x.name }));
    const p = makePicker({ cls: 'mass-merchant', options: opts, value: m.merchantIds, placeholder: 'Alle Händler (optional)…', wrapCls: 'col-span-12 sm:col-span-4 min-w-0', btnCls: 'text-xs text-white', multi: true });
    host.querySelector('#mass-m, .mass-m-wrap')?.replaceWith(p);
    p.classList.add('mass-m-wrap');
    p.addEventListener('change', () => { m.merchantIds = p.getValues(); loadPreview(); });
  };
  loadMassMerchants(ctx).then(mountMerchants).catch(e => { q('#mass-preview').textContent = 'Händler laden fehlgeschlagen: ' + (e.message || e); });
  if (hasSource()) loadPreview(); else updatePreview();

  q('#mass-apply').addEventListener('click', async () => {
    const btn = q('#mass-apply');
    if (btn.disabled) return;
    const t = targets();
    const hasTarget = Boolean(m.accountId || (withCo && m.coId));
    if (!hasSource() || !hasTarget || !(t.acc.length || t.co.length || m.setDefault)) return;
    btn.disabled = true;
    const co = (withCo && m.coId) ? ctx.costObjects.find(c => c.id === m.coId) : null;
    const mLabel = m.merchantIds.length === 1
      ? `„${m.merchants.find(x => x.id === m.merchantIds[0])?.name || ''}“`
      : (m.merchantIds.length > 1 ? `${m.merchantIds.length} Händler` : '');
    const srcAccLabel = m.sourceAccountIds.length === 1
      ? `Quellkonto ${m.sourceAccountIds[0]}`
      : (m.sourceAccountIds.length > 1 ? `${m.sourceAccountIds.length} Quellkonten` : '');
    const pq = m.purposeFilter.trim();
    const dateLabel = (m.dateFrom || m.dateTo) ? `Zeitraum ${m.dateFrom || '…'} – ${m.dateTo || '…'}` : '';
    const srcLabel = [mLabel, srcAccLabel, pq && `Verwendungszweck „${pq}“`, dateLabel].filter(Boolean).join(' + ');
    const msgParts = [];
    if (m.accountId) {
      const accDocs = new Set(t.acc.map(i => i.docId)).size;
      msgParts.push(`${t.acc.length} Position(en) (${accDocs} Beleg(e)) → Konto ${m.accountId}`);
    }
    if (co) {
      msgParts.push(`${t.co.length} Position(en) → ${co.code}${m.accrual > 1 ? ` (auf ${m.accrual} Monate)` : ''}`);
    }
    if (!await confirmDialog({
      title: 'Massenzuordnung',
      message: `${srcLabel}: ${msgParts.join(' und ')} zuordnen${m.setDefault ? (pq ? ' und als Verwendungszweck-Regel merken' : ' und als Händler-Standard merken') : ''}?`,
      confirmLabel: 'Zuordnen'
    })) {
      updatePreview();
      return;
    }
    btn.textContent = 'Wird zugeordnet…';
    const progWrap = q('#mass-progress'), progLabel = q('#mass-progress-label'), progPct = q('#mass-progress-pct'), progBar = q('#mass-progress-bar');
    try {
      const accTargetIds = new Set(t.acc.map(i => i.id));
      const coTargetIds = new Set(t.co.map(i => i.id));
      const reclassifiedDocIds = new Set(t.acc.map(i => i.docId));
      const remainingCoIds = t.co.filter(i => !reclassifiedDocIds.has(i.docId)).map(i => i.id);
      const coBatches = Math.ceil(remainingCoIds.length / 100);
      const totalSteps = Math.max(1, reclassifiedDocIds.size + coBatches + (m.setDefault ? 1 : 0));
      let doneSteps = 0;
      const setProgress = (label) => {
        const pct = Math.min(100, Math.round((doneSteps / totalSteps) * 100));
        progLabel.textContent = label;
        progPct.textContent = `${pct} %`;
        progBar.style.width = `${pct}%`;
      };
      progWrap.classList.remove('hidden');
      setProgress('Starte Zuordnung…');

      let docIdx = 0;
      let skippedReversed = 0;
      let appliedAccCount = 0;
      let appliedCoCount = 0;
      const massNewDocIds = [];
      const massRevertedSnaps = [];
      const massCoRestores = [];
      for (const docId of reclassifiedDocIds) {
        const docInfo = m.preview.docsById.get(docId);
        docIdx++;
        if (!docInfo) { doneSteps++; continue; }
        setProgress(`Beleg ${docIdx} von ${reclassifiedDocIds.size} umbuchen…`);
        const newSplits = docInfo.counterItems.map(i => ({
          account_id: accTargetIds.has(i.id) ? m.accountId : i.account_id,
          amount: Number(i.amount),
          description: i.description || '',
          cost_object_id: coTargetIds.has(i.id) ? m.coId : (i.cost_object_id || null),
          accrual_months: coTargetIds.has(i.id) ? m.accrual : (i.accrual_months || 1)
        }));
        const snap = ctx.snapshotDoc(docInfo.doc, docInfo.id);
        try {
          const newDocId = await ctx.ledger.reclassifyOrSplitDocument(
            docInfo.id,
            docInfo.bankItem.account_id,
            Number(docInfo.bankItem.amount),
            newSplits,
            { notes: docInfo.doc?.notes }
          );
          if (newDocId) massNewDocIds.push(newDocId);
          if (snap) massRevertedSnaps.push(snap);
          appliedAccCount += docInfo.counterItems.filter(i => accTargetIds.has(i.id)).length;
          appliedCoCount += docInfo.counterItems.filter(i => coTargetIds.has(i.id)).length;
        } catch (docErr) {
          if (/bereits storniert oder umgebucht|already reversed/i.test(docErr?.message || '')) {
            skippedReversed++;
            doneSteps++;
            setProgress(`Beleg ${docIdx} von ${reclassifiedDocIds.size} übersprungen (bereits umgebucht)`);
            continue;
          }
          throw docErr;
        }
        doneSteps++;
        setProgress(`Beleg ${docIdx} von ${reclassifiedDocIds.size} umgebucht`);
      }

      const coItemById = new Map(t.co.map(i => [i.id, i]));
      for (const id of remainingCoIds) {
        const prev = coItemById.get(id);
        if (prev) massCoRestores.push({ id, cost_object_id: prev.cost_object_id || null, accrual_months: prev.accrual_months || 1 });
      }
      for (let i = 0; i < remainingCoIds.length; i += 100) {
        setProgress(`Kontierung aktualisieren (${Math.min(i + 100, remainingCoIds.length)}/${remainingCoIds.length})…`);
        const { error } = await ctx.sb.from('fin_document_items')
          .update({ cost_object_id: m.coId, accrual_months: m.accrual })
          .in('id', remainingCoIds.slice(i, i + 100));
        if (error) throw error;
        doneSteps++;
        setProgress('Kontierung aktualisiert');
      }
      appliedCoCount += remainingCoIds.length;
      ctx.recordRecentInternalOrders([m.coId]);

      let ruleSavedNote = '';
      if (m.setDefault) {
        setProgress('Standard / Regel speichern…');
        if (pq && m.accountId) {
          if (ctx.hasRules) {
            await ctx.saveRuleRows([{ keyword: pq, account_id: m.accountId, hits: 1, source: 'manual' }]);
            ruleSavedNote = ', als Regel gemerkt';
          } else {
            ctx.onNotify('Hinweis: Regel nicht gespeichert (Tabelle fin_category_rules fehlt).');
          }
        } else if (!pq && m.merchantIds.length) {
          const patch = {};
          if (m.accountId) patch.default_account_id = m.accountId;
          if (co) patch.default_cost_object_id = m.coId;
          if (Object.keys(patch).length) {
            const { error: dErr } = await ctx.sb.from('fin_merchants').update(patch).in('id', m.merchantIds);
            if (dErr) throw new Error('Standard nicht gespeichert: ' + dErr.message);
            ruleSavedNote = ', als Standard gemerkt';
          }
        }
        doneSteps++;
      }
      doneSteps = totalSteps;
      setProgress('Abgeschlossen');

      const doneParts = [];
      if (m.accountId) doneParts.push(`${appliedAccCount} Position(en) → Konto ${m.accountId}`);
      if (co) doneParts.push(`${appliedCoCount} Position(en) → ${co.code}`);
      if (massRevertedSnaps.length || massCoRestores.length) {
        ctx.pushUndo({
          label: `Massenzuordnung (${doneParts.join(', ')})`,
          reverseDocIds: massNewDocIds,
          recreateDocs: massRevertedSnaps,
          restoreCoItems: massCoRestores
        });
      }
      const skippedNote = skippedReversed
        ? ` (${skippedReversed} bereits stornierte/umgebuchte Beleg${skippedReversed === 1 ? '' : 'e'} übersprungen)`
        : '';
      ctx.onNotify(`${doneParts.length ? doneParts.join(', ') + ' zugeordnet' : 'Keine offenen Positionen geändert'}${ruleSavedNote}${skippedNote}`);
      m.preview = null; m.merchantIds = []; m.sourceAccountIds = []; m.purposeFilter = ''; m.dateFrom = ''; m.dateTo = '';
      await ctx.refresh();
    } catch (e) {
      progWrap.classList.add('hidden');
      btn.textContent = 'Zuordnen';
      ctx.onNotify('Zuordnung fehlgeschlagen: ' + (e.message || e));
      m.preview = null;
      if (hasSource()) loadPreview(); else updatePreview();
    }
  });
}
