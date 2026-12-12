// journalRulesPanel.js – Verwaltung der Stichwortregeln (fin_category_rules) im Buchungsjournal
import { makePicker } from './picker.js?v=20261208-245';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function loadRules(ctx) {
  const { data, error } = await ctx.sb.from('fin_category_rules').select('*').order('account_id').order('keyword');
  if (error) { console.warn('Stichwortregeln nicht verfügbar:', error.message); ctx.rules = []; ctx.hasRules = false; return; }
  ctx.rules = data || [];
  ctx.hasRules = true;
}

export async function saveRuleRows(ctx, rows) {
  if (!ctx.hasRules || !rows.length) return;
  let res = await ctx.sb.from('fin_category_rules')
    .upsert(rows, { onConflict: 'user_id,keyword,account_id' }).select();
  if (res.error && /manual_cost_object/.test(res.error.message || '')) {
    const stripped = rows.map(({ manual_cost_object, ...rest }) => rest);
    res = await ctx.sb.from('fin_category_rules')
      .upsert(stripped, { onConflict: 'user_id,keyword,account_id' }).select();
    if (!res.error && rows.some(r => r.manual_cost_object)) {
      ctx.onNotify('Regel gespeichert, aber „Kontierung manuell“ benötigt Migration supabase/category-rules-manual-co.sql.');
    }
  }
  if (res.error) throw res.error;
  for (const r of res.data || []) {
    const i = ctx.rules.findIndex(x => x.keyword === r.keyword && x.account_id === r.account_id);
    if (i >= 0) ctx.rules[i] = r; else ctx.rules.push(r);
  }
  ctx.rules.sort((a, b) => a.account_id.localeCompare(b.account_id) || a.keyword.localeCompare(b.keyword));
}

export function renderRulesPanel(ctx) {
  if (!ctx.hasRules || !ctx.showRules) return '';
  const byAcc = new Map();
  for (const r of ctx.rules) (byAcc.get(r.account_id) || byAcc.set(r.account_id, []).get(r.account_id)).push(r);
  const groups = [...byAcc.entries()].map(([acc, list]) => `<div class="py-2 px-2">
    <div class="text-xs font-medium text-zinc-300 mb-1">${esc(ctx.getAccountName(acc))}</div>
    <div class="flex flex-wrap gap-1.5">${list.map(r => `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs border ${r.source === 'manual' ? 'bg-sky-500/10 text-sky-300 border-sky-500/30' : 'bg-zinc-800 text-zinc-300 border-zinc-700'}" title="${r.source === 'manual' ? 'manuell' : 'gelernt'}, ${Number(r.hits)}× bestätigt">
      ${esc(r.keyword)}${r.manual_cost_object ? ' <span class="text-[10px] text-amber-300">· CO manuell</span>' : ''}${r.source === 'manual' ? '' : ` <span class="text-zinc-500">${Number(r.hits)}</span>`}
      <button type="button" class="rule-del text-zinc-500 hover:text-red-400" data-id="${esc(r.id)}" aria-label="Regel löschen">✕</button></span>`).join('')}</div>
  </div>`).join('');
  return `<div class="mb-4 border border-zinc-700 bg-zinc-950/60 rounded-xl p-3">
    <div class="flex justify-between items-center mb-1">
      <span class="text-sm font-medium text-zinc-200">Stichwortregeln (${ctx.rules.length})</span>
      <button type="button" id="rules-close" class="text-xs text-zinc-400 hover:text-white px-2 py-1">Schließen</button>
    </div>
    <p class="text-[11px] text-zinc-500 mb-2">Gelernte Wörter entstehen automatisch, wenn du eine PayPal-/Amazon-Aufteilung buchst. Eigene Regeln (blau) gelten für Teiltexte (Händler oder Verwendungszweck) beim Bank-Import und im Split-Editor.</p>
    <div class="divide-y divide-zinc-800/80">${groups || '<p class="text-sm text-zinc-500 py-2">Noch keine Regeln.</p>'}</div>
    <div class="mt-3 pt-3 border-t border-zinc-800 grid grid-cols-12 gap-2 items-center">
      <input id="rule-keyword" type="text" placeholder="Stichwort, z. B. db vertrieb gmbh" class="col-span-12 sm:col-span-5 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs text-zinc-200">
      <div class="rule-acc-slot col-span-8 sm:col-span-5"></div>
      <button type="button" id="rule-add" class="col-span-4 sm:col-span-2 text-xs stash-brand-grad font-semibold px-3 py-1.5 rounded-xl transition hover:opacity-90">Hinzufügen</button>
      <label class="col-span-12 flex items-center gap-2 text-xs text-zinc-400 cursor-pointer pt-0.5">
        <input id="rule-manual-co" type="checkbox" class="rounded bg-zinc-900 border-zinc-700 text-emerald-500">
        <span>Kontierungsobjekt manuell (nie automatisch zuordnen/vorschlagen)</span>
      </label>
    </div>
  </div>`;
}

export function bindRulesPanel(ctx) {
  const slot = ctx.container.querySelector('.rule-acc-slot');
  if (slot) slot.replaceWith(makePicker({
    cls: 'rule-account', wrapCls: 'col-span-8 sm:col-span-5 min-w-0', btnCls: 'text-xs text-white',
    options: ctx.groupedAccountOptions()
  }));
  ctx.container.querySelector('#rules-close')?.addEventListener('click', () => { ctx.showRules = false; ctx.renderList(); });
  ctx.container.querySelector('#rule-add')?.addEventListener('click', async () => {
    const keyword = ctx.container.querySelector('#rule-keyword').value.trim().toLowerCase();
    const account = ctx.container.querySelector('.rule-account')?.value;
    const manualCo = Boolean(ctx.container.querySelector('#rule-manual-co')?.checked);
    if (!keyword || !account) { ctx.onNotify('Bitte Stichwort und Konto angeben.'); return; }
    try {
      await saveRuleRows(ctx, [{ keyword, account_id: account, hits: 1, source: 'manual', manual_cost_object: manualCo }]);
      ctx.renderList();
    } catch (e) { ctx.onNotify('Regel speichern fehlgeschlagen: ' + (e.message || e)); }
  });
  ctx.container.querySelectorAll('.rule-del').forEach(btn => btn.addEventListener('click', async () => {
    const { error } = await ctx.sb.from('fin_category_rules').delete().eq('id', btn.dataset.id);
    if (error) { ctx.onNotify('Regel löschen fehlgeschlagen: ' + error.message); return; }
    ctx.rules = ctx.rules.filter(r => String(r.id) !== btn.dataset.id);
    ctx.renderList();
  }));
}
