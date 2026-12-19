// chatView.js – Schwebender Stash-Chat mit Live-Zugriff auf public.timeline_visits & Hauptbuch
import { getAiConfig, AI_DEFAULTS } from './aiSuggest.js?v=20261219-017';
import { saveTimelineSyncKeyToProfile } from './profile.js?v=20261219-017';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function localTodayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatChatText(text) {
  let s = esc(String(text || '').trim());
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong class="text-white font-semibold">$1</strong>');
  s = s.replace(/`([^`]+)`/g, '<code class="px-1 py-0.5 rounded bg-zinc-950 text-emerald-300 text-[11px] font-mono">$1</code>');
  s = s.replace(/\n/g, '<br>');
  return s;
}

const TOOL_SPECS = [
  {
    name: 'timeline_by_date',
    description: 'Fragt Google-Timeline-Besuche (public.timeline_visits) für ein einzelnes Datum oder einen Datumsbereich ab.',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Einzelnes Datum im Format YYYY-MM-DD' },
        from_date: { type: 'string', description: 'Startdatum YYYY-MM-DD (bei Bereichsabfrage)' },
        to_date: { type: 'string', description: 'Enddatum YYYY-MM-DD (bei Bereichsabfrage)' }
      }
    }
  },
  {
    name: 'timeline_search_place',
    description: 'Sucht in den Google-Timeline-Besuchen (public.timeline_visits über sync_key) nach einem Ortsnamen, Geschäft oder Typ.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Suchbegriff (z. B. REWE, IKEA, Berlin, gym, restaurant)' },
        from_date: { type: 'string', description: 'Optionales Startdatum YYYY-MM-DD' },
        to_date: { type: 'string', description: 'Optionales Enddatum YYYY-MM-DD' },
        limit: { type: 'integer', description: 'Max. Anzahl Treffer (Standard 30)' }
      },
      required: ['query']
    }
  },
  {
    name: 'ledger_search_documents',
    description: 'Sucht aktive Buchungsbelege im Stash-Hauptbuch (fin_documents) nach Händler, Beschreibung, Konto oder Zeitraum.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optionaler Suchbegriff für Händler oder Positionstext' },
        from_date: { type: 'string', description: 'Optionales Startdatum YYYY-MM-DD' },
        to_date: { type: 'string', description: 'Optionales Enddatum YYYY-MM-DD' },
        account_id: { type: 'string', description: 'Optionale Konto-ID (z. B. 4990, 4310)' },
        status: { type: 'string', description: 'Optional: open oder cleared' },
        limit: { type: 'integer', description: 'Max. Anzahl Belege (Standard 25)' }
      }
    }
  },
  {
    name: 'ledger_summary',
    description: 'Berechnet Einnahmen, Ausgaben und Top-Konten/Händler aus dem Stash-Hauptbuch für einen Zeitraum.',
    parameters: {
      type: 'object',
      properties: {
        from_date: { type: 'string', description: 'Startdatum YYYY-MM-DD' },
        to_date: { type: 'string', description: 'Enddatum YYYY-MM-DD' }
      },
      required: ['from_date', 'to_date']
    }
  },
  {
    name: 'ledger_list_cost_objects',
    description: 'Listet Kostenstellen, Innenaufträge und Profit Center aus fin_cost_objects auf (inkl. abgeschlossener Objekte, Code, Name, Zeitraum und Budget).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optionaler Suchbegriff für Name, Code oder Zeitraum (z. B. Köln, Urlaub, 11/2025)' },
        type: { type: 'string', description: 'Optional: INTERNAL_ORDER, COST_CENTER oder PROFIT_CENTER' },
        include_closed: { type: 'boolean', description: 'Abgeschlossene (CLOSED) Objekte einschließen (Standard: true)' }
      }
    }
  },
  {
    name: 'ledger_cost_object_summary',
    description: 'Berechnet die Gesamtkosten und listet alle Buchungspositionen eines Innenauftrags oder einer Kostenstelle (inkl. zugeordneter Innenaufträge).',
    parameters: {
      type: 'object',
      properties: {
        cost_object_id: { type: 'string', description: 'UUID des Kontierungsobjekts aus ledger_list_cost_objects' },
        query: { type: 'string', description: 'Alternativ Suchbegriff für Name oder Code des Innenauftrags / der Kostenstelle' },
        from_date: { type: 'string', description: 'Optionales Startdatum YYYY-MM-DD (weglassen, um alle Buchungen inkl. Vorausbuchungen zu erfassen)' },
        to_date: { type: 'string', description: 'Optionales Enddatum YYYY-MM-DD' }
      }
    }
  },
  {
    name: 'set_journal_filter',
    description: 'Setzt interaktiv Filter im Buchungsjournal und wechselt in die Journal-Ansicht. Nur aufrufen, wenn der Nutzer das Journal filtern, anzeigen oder einschränken möchte.',
    parameters: {
      type: 'object',
      properties: {
        accounts: {
          type: 'array',
          items: { type: 'string' },
          description: 'Liste von Sachkontonummern (z. B. ["4500"], ["1010", "4310"]). Sammelkonten werden bei includeChildren=true automatisch auf ihre Unterkonten erweitert.'
        },
        includeChildren: {
          type: 'boolean',
          description: 'Ob Sammelkonten auf alle zugehörigen Unterkonten erweitert werden sollen (Standard: true).'
        },
        costCenter: {
          type: 'string',
          description: 'Optionale Kostenstelle (Code, Name oder ID, z. B. "5000-REISEN" oder "Reisen").'
        },
        internalOrder: {
          type: 'string',
          description: 'Optionaler statistischer Innenauftrag (Nummer, Name oder ID, z. B. "10001" oder "Köln").'
        },
        dateFrom: {
          type: 'string',
          description: 'Optionales Startdatum im ISO-Format YYYY-MM-DD.'
        },
        dateTo: {
          type: 'string',
          description: 'Optionales Enddatum im ISO-Format YYYY-MM-DD.'
        },
        minAmount: {
          type: 'number',
          description: 'Optionaler Mindestbetrag (absolut in EUR).'
        },
        maxAmount: {
          type: 'number',
          description: 'Optionaler Höchstbetrag (absolut in EUR).'
        },
        textQuery: {
          type: 'string',
          description: 'Optionaler Freitext-Suchbegriff für Geschäftspartner, Verwendungszweck oder Notizen.'
        },
        reset: {
          type: 'boolean',
          description: 'Wenn true, werden alle Journal-Filter zurückgesetzt.'
        }
      }
    }
  },
  {
    name: 'reset_journal_filters',
    description: 'Setzt alle aktiven Filter im Buchungsjournal zurück und zeigt wieder alle aktiven Belege.',
    parameters: {
      type: 'object',
      properties: {}
    }
  }
];

const ALLOWED_TOOL_NAMES = new Set(TOOL_SPECS.map(t => t.name));

function isValidIsoDateStrict(val) {
  if (typeof window !== 'undefined' && window.FinParse?.isValidIsoDate) {
    return window.FinParse.isValidIsoDate(val);
  }
  const s = String(val || '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function expandAccountsReadOnly(ids, accounts, includeChildren = true) {
  if (typeof window !== 'undefined' && window.FinParse?.expandAccountIdList) {
    return window.FinParse.expandAccountIdList(ids, accounts, { includeChildren });
  }
  const out = new Set();
  const expanded = [];
  for (const raw of ids) {
    const rootStr = String(raw || '').trim();
    if (!rootStr) continue;
    if (!includeChildren) { out.add(rootStr); continue; }
    const branch = new Set([rootStr]);
    let added = true;
    while (added) {
      added = false;
      for (const a of accounts || []) {
        const id = String(a?.id || '');
        const pid = a?.parent_id != null ? String(a.parent_id) : '';
        if (id && pid && branch.has(pid) && !branch.has(id)) {
          branch.add(id);
          added = true;
        }
      }
    }
    const children = [];
    for (const id of branch) {
      out.add(id);
      if (id !== rootStr) children.push(id);
    }
    if (children.length) expanded.push({ root: rootStr, children });
  }
  return { ids: [...out], expanded };
}

const MIC_ICON_SVG = `<svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>`;
const STOP_ICON_SVG = `<svg class="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>`;

export class ChatController {
  constructor(sb, toast, getAccounts, opts = {}) {
    this.sb = sb;
    this.toast = toast;
    this.getAccounts = getAccounts;
    this.onApplyJournalFilter = typeof opts?.onApplyJournalFilter === 'function' ? opts.onApplyJournalFilter : null;
    this._turnFilterAction = null;
    this.visible = false;
    this.open = false;
    this.settingsOpen = false;
    this.busy = false;
    this.statusText = '';
    this.listening = false;
    this.voiceMode = '';
    this.voiceStatusText = '';
    this.voiceAutoSend = false;
    this.voiceCancelled = false;
    this.speechRec = null;
    this.mediaRecorder = null;
    this.mediaStream = null;
    this.audioChunks = [];
    this.messages = []; // [{ role: 'user'|'assistant', text: string }]
    this.mounted = false;
  }

  mount() {
    if (this.mounted) return;
    this.mounted = true;

    const wrap = document.createElement('div');
    wrap.id = 'stash-chat-root';
    wrap.innerHTML = `
      <section id="stash-chat-drawer" aria-label="Stash-Chat"
        class="hidden fixed bottom-20 right-3 sm:right-5 z-[60] w-[calc(100vw-1.5rem)] sm:w-[27rem] flex flex-col bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl shadow-black/80 overflow-hidden"
        style="height: 34rem; max-height: 76vh; max-height: 76dvh;">
        <header class="flex items-center justify-between gap-2 px-4 py-3 bg-zinc-950/90 border-b border-zinc-800 shrink-0">
          <div class="flex items-center gap-2 min-w-0">
            <span class="w-2 h-2 rounded-full bg-emerald-400 shrink-0"></span>
            <h2 class="text-sm font-semibold text-white truncate">Stash-Chat</h2>
            <span id="chat-provider-badge" class="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 font-mono truncate"></span>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button type="button" id="chat-btn-settings" title="Timeline & KI-Einstellungen" class="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition">
              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
            </button>
            <button type="button" id="chat-btn-clear" title="Verlauf leeren" class="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition">
              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>
            </button>
            <button type="button" id="chat-btn-close" aria-label="Schließen" class="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition">✕</button>
          </div>
        </header>

        <div id="chat-settings" class="hidden px-4 py-3 bg-zinc-950/70 border-b border-zinc-800 space-y-2 text-xs shrink-0">
          <div class="flex items-center justify-between">
            <span class="font-medium text-zinc-200">Timeline-Sync (Ember)</span>
            <span id="chat-sync-status" class="text-[11px] text-zinc-400"></span>
          </div>
          <div class="flex gap-2">
            <input id="chat-sync-key" type="text" placeholder="sync_key aus Ember einfügen…" autocomplete="off"
              class="flex-1 min-w-0 bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 font-mono">
            <button type="button" id="chat-sync-save" class="px-3 py-1.5 rounded-xl stash-brand-grad font-semibold transition hover:opacity-90 shrink-0">Speichern</button>
          </div>
          <p id="chat-ai-hint" class="text-[11px] text-zinc-500"></p>
        </div>

        <div id="chat-messages" class="flex-1 overflow-y-auto p-3.5 space-y-3 text-sm"></div>

        <div id="chat-status-bar" class="hidden px-4 py-1.5 text-[11px] text-emerald-300 bg-zinc-950/80 border-t border-zinc-800/80 shrink-0"></div>

        <form id="chat-form" class="p-3 bg-zinc-950/90 border-t border-zinc-800 flex items-end gap-2 shrink-0">
          <textarea id="chat-input" rows="1" placeholder="Frage stellen (z. B. Wo war ich gestern?)…"
            class="flex-1 min-w-0 resize-none bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 max-h-28"></textarea>
          <button type="button" id="chat-mic" aria-label="Spracheingabe starten" title="Spracheingabe"
            class="p-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 hover:text-emerald-400 disabled:opacity-40 disabled:cursor-not-allowed transition shrink-0 flex items-center justify-center">
            ${MIC_ICON_SVG}
          </button>
          <button type="submit" id="chat-send"
            class="px-3.5 py-2 rounded-xl stash-brand-grad text-sm font-semibold transition hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed shrink-0">
            Senden
          </button>
        </form>
      </section>
    `;
    document.body.appendChild(wrap);

    document.getElementById('chat-mic').onclick = () => this.toggleVoiceInput({ autoSend: true });
    document.getElementById('chat-btn-close').onclick = () => this.toggleOpen(false);
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && this.open) this.toggleOpen(false);
    });
    document.getElementById('chat-btn-settings').onclick = () => {
      this.settingsOpen = !this.settingsOpen;
      this.renderSettings();
    };
    document.getElementById('chat-btn-clear').onclick = () => {
      if (this.busy) return;
      this.messages = [];
      this.renderMessages();
    };
    document.getElementById('chat-sync-save').onclick = async () => {
      const btn = document.getElementById('chat-sync-save');
      const val = document.getElementById('chat-sync-key').value;
      btn.disabled = true;
      try {
        const res = await saveTimelineSyncKeyToProfile(this.sb, val);
        const where = res.synced ? 'im Profil' : 'lokal';
        this.toast(res.value ? `Timeline sync_key ${where} gespeichert` : `Timeline sync_key ${res.synced ? 'aus dem Profil' : 'lokal'} entfernt`);
        this.renderSettings();
        window.FinProfileUI?.refreshAvatar?.();
        this.renderMessages();
      } catch (e) {
        this.toast('Timeline sync_key speichern fehlgeschlagen: ' + (e?.message || e));
      } finally {
        btn.disabled = false;
      }
    };

    const input = document.getElementById('chat-input');
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        document.getElementById('chat-form').requestSubmit();
      }
    });
    document.getElementById('chat-form').onsubmit = (ev) => {
      ev.preventDefault();
      const text = input.value.trim();
      if (!text || this.busy) return;
      input.value = '';
      this.sendMessage(text);
    };
  }

  setVisible(visible) {
    this.visible = !!visible;
    this.mount();
    const drawer = document.getElementById('stash-chat-drawer');
    if (!this.visible) {
      this.stopVoiceInput(true);
      this.open = false;
      drawer?.classList.add('hidden');
      return;
    }
    drawer?.classList.toggle('hidden', !this.open);
    this.renderSettings();
    this.renderMessages();
  }

  toggleOpen(force) {
    this.mount();
    if (!this.visible) this.visible = true;
    this.open = typeof force === 'boolean' ? force : !this.open;
    const drawer = document.getElementById('stash-chat-drawer');
    drawer?.classList.toggle('hidden', !this.open);
    if (!this.open) {
      this.stopVoiceInput(true);
      return;
    }
    this.renderSettings();
    this.renderMessages();
    setTimeout(() => document.getElementById('chat-input')?.focus(), 30);
  }

  renderSettings() {
    const panel = document.getElementById('chat-settings');
    if (!panel) return;
    panel.classList.toggle('hidden', !this.settingsOpen);

    const aiCfg = getAiConfig();
    const badge = document.getElementById('chat-provider-badge');
    if (badge) {
      badge.textContent = aiCfg.apiKey ? (AI_DEFAULTS[aiCfg.provider]?.label || aiCfg.provider) : 'Key fehlt';
      badge.className = `text-[10px] px-1.5 py-0.5 rounded font-mono truncate ${aiCfg.apiKey ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`;
    }

    const syncKey = window.FinTimeline?.getTimelineSyncKey() || '';
    const syncInput = document.getElementById('chat-sync-key');
    if (syncInput && document.activeElement !== syncInput) syncInput.value = syncKey;

    const syncStatus = document.getElementById('chat-sync-status');
    if (syncStatus) {
      syncStatus.textContent = syncKey ? 'Aktiv' : 'Nicht gesetzt';
      syncStatus.className = `text-[11px] ${syncKey ? 'text-emerald-400' : 'text-amber-400'}`;
    }

    const hint = document.getElementById('chat-ai-hint');
    if (hint) {
      hint.textContent = aiCfg.apiKey
        ? `KI-Modell: ${aiCfg.model} (konfiguriert unter Konten)`
        : 'Hinweis: KI-API-Key bitte unter Tab „Konten → KI-Vorschläge“ hinterlegen.';
    }
  }

  renderMessages() {
    const box = document.getElementById('chat-messages');
    if (!box) return;

    const aiCfg = getAiConfig();
    const syncKey = window.FinTimeline?.getTimelineSyncKey() || '';

    if (!this.messages.length) {
      const chips = [
        'Wo war ich gestern?',
        'Ausgaben der letzten 7 Tage',
        'Welche Innenaufträge gibt es?'
      ];
      box.innerHTML = `
        <div class="bg-zinc-950/70 border border-zinc-800/80 rounded-xl p-3 space-y-2 text-xs text-zinc-300">
          <p class="font-medium text-zinc-100">Frag mich zu deiner Timeline, deinen Finanzen oder Innenaufträgen.</p>
          <p class="text-zinc-400">Live-Zugriff auf <code class="text-emerald-300">timeline_visits</code>, Stash-Belege sowie Kostenstellen &amp; Innenaufträge – per Text oder Mikrofon.</p>
          ${!aiCfg.apiKey ? '<p class="text-amber-300">⚠ Bitte zuerst unter <strong>Konten → KI-Vorschläge</strong> einen Gemini- oder OpenAI-Key speichern.</p>' : ''}
          ${!syncKey ? '<p class="text-amber-300">⚠ Für Timeline-Abfragen oben über das Zahnrad deinen <code class="text-amber-200">sync_key</code> eintragen.</p>' : ''}
          <div class="flex flex-wrap gap-1.5 pt-1">
            ${chips.map(c => `<button type="button" data-chat-chip="${esc(c)}" class="text-left px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700/70 transition">${esc(c)}</button>`).join('')}
          </div>
        </div>`;
      box.querySelectorAll('[data-chat-chip]').forEach(btn => {
        btn.onclick = () => {
          if (this.busy) return;
          this.sendMessage(btn.dataset.chatChip);
        };
      });
      return;
    }

    box.innerHTML = this.messages.map((m, idx) => {
      if (m.role === 'user') {
        return `<div class="flex justify-end"><div class="max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2 bg-emerald-600/25 border border-emerald-500/30 text-zinc-100 leading-relaxed">${formatChatText(m.text)}</div></div>`;
      }
      const fa = m.filterAction;
      const actionHtml = fa ? `
        <div class="mt-2 pt-2 border-t border-zinc-700/60 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span class="text-emerald-300 font-medium">${esc(fa.summary)}</span>
          ${!fa.reset && this.onApplyJournalFilter
            ? `<button type="button" data-chat-reset-filter="${idx}" class="px-2 py-0.5 rounded-full bg-zinc-900 hover:bg-zinc-950 border border-zinc-600 text-zinc-200 hover:text-white transition shrink-0">Zurücksetzen ✕</button>`
            : ''}
        </div>
      ` : '';
      return `<div class="flex justify-start"><div class="max-w-[92%] rounded-2xl rounded-bl-sm px-3.5 py-2 bg-zinc-800/90 border border-zinc-700/60 text-zinc-200 leading-relaxed">${formatChatText(m.text)}${actionHtml}</div></div>`;
    }).join('');
    box.querySelectorAll('[data-chat-reset-filter]').forEach(btn => {
      btn.onclick = async () => {
        if (!this.onApplyJournalFilter) return;
        try {
          await this.onApplyJournalFilter({ reset: true }, 'manual');
          this.toast('Journal-Filter zurückgesetzt.');
        } catch (err) {
          this.toast('Filter zurücksetzen fehlgeschlagen: ' + (err?.message || err));
        }
      };
    });
    box.scrollTop = box.scrollHeight;
  }

  updateStatusBar() {
    if (typeof document === 'undefined') return;
    const bar = document.getElementById('chat-status-bar');
    if (!bar) return;
    if (this.busy && this.statusText) {
      bar.textContent = this.statusText;
      bar.classList.remove('hidden');
    } else if (this.listening && this.voiceStatusText) {
      bar.textContent = this.voiceStatusText;
      bar.classList.remove('hidden');
    } else {
      bar.textContent = '';
      bar.classList.add('hidden');
    }
  }

  setBusy(busy, statusText = '') {
    this.busy = busy;
    this.statusText = statusText;
    if (typeof document === 'undefined') return;
    const sendBtn = document.getElementById('chat-send');
    const micBtn = document.getElementById('chat-mic');
    if (sendBtn) sendBtn.disabled = busy;
    if (micBtn) micBtn.disabled = busy;
    this.updateStatusBar();
  }

  updateVoiceUi() {
    const micBtn = document.getElementById('chat-mic');
    if (micBtn) {
      micBtn.innerHTML = this.listening ? STOP_ICON_SVG : MIC_ICON_SVG;
      micBtn.setAttribute('aria-label', this.listening ? 'Spracheingabe stoppen' : 'Spracheingabe starten');
      micBtn.title = this.listening ? 'Aufnahme stoppen' : 'Spracheingabe';
      micBtn.className = this.listening
        ? 'p-2 rounded-xl bg-rose-600 hover:bg-rose-500 border border-rose-400 text-white animate-pulse transition shrink-0 flex items-center justify-center'
        : 'p-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 hover:text-emerald-400 disabled:opacity-40 disabled:cursor-not-allowed transition shrink-0 flex items-center justify-center';
    }
    this.updateStatusBar();
  }

  toggleVoiceInput(opts = {}) {
    if (this.listening) {
      this.stopVoiceInput(false);
    } else {
      this.startVoiceInput(opts);
    }
  }

  startVoiceInput({ autoSend = true } = {}) {
    if (this.busy || this.listening) return;
    const input = document.getElementById('chat-input');
    const baseText = input ? input.value.trim() : '';
    this.voiceAutoSend = autoSend && !baseText;
    this.voiceCancelled = false;

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SpeechRec) {
      this.startSpeechRecognition(SpeechRec, baseText);
      return;
    }
    if (navigator.mediaDevices?.getUserMedia && window.MediaRecorder) {
      this.startMediaRecorder(baseText);
      return;
    }
    this.toast('Spracheingabe wird von diesem Browser nicht unterstützt.');
  }

  startSpeechRecognition(SpeechRec, baseText) {
    const input = document.getElementById('chat-input');
    const rec = new SpeechRec();
    rec.lang = 'de-DE';
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;

    this.speechRec = rec;
    this.voiceMode = 'speech';
    this.listening = true;
    this.voiceStatusText = '🎙️ Höre zu… (Tippen zum Stoppen)';
    this.updateVoiceUi();

    rec.onresult = (ev) => {
      if (this.voiceCancelled || !input) return;
      let transcript = '';
      for (let i = 0; i < ev.results.length; i++) {
        transcript += ev.results[i][0]?.transcript || '';
      }
      const clean = transcript.trim();
      input.value = baseText ? (clean ? `${baseText} ${clean}` : baseText) : clean;
    };

    rec.onerror = (ev) => {
      const code = ev?.error || '';
      if (code === 'aborted' || this.voiceCancelled) return;
      if ((code === 'network' || code === 'service-not-allowed') && navigator.mediaDevices?.getUserMedia && window.MediaRecorder && getAiConfig().apiKey) {
        this.voiceCancelled = true;
        try { rec.abort(); } catch { /* ignore */ }
        this.listening = false;
        this.speechRec = null;
        this.voiceStatusText = '';
        this.startMediaRecorder(baseText);
        return;
      }
      if (code === 'no-speech') {
        this.toast('Keine Sprache erkannt.');
      } else if (code === 'not-allowed') {
        this.toast('Mikrofon-Zugriff wurde verweigert.');
      } else {
        this.toast(`Spracherkennung fehlgeschlagen (${code || 'Fehler'}).`);
      }
    };

    rec.onend = () => {
      this.listening = false;
      this.speechRec = null;
      this.voiceStatusText = '';
      this.updateVoiceUi();
      if (this.voiceCancelled || !input) return;
      const text = input.value.trim();
      if (text && this.voiceAutoSend && !this.busy) {
        input.value = '';
        this.sendMessage(text);
      } else if (text) {
        input.focus();
      }
    };

    try {
      rec.start();
    } catch (e) {
      this.listening = false;
      this.speechRec = null;
      this.voiceStatusText = '';
      this.updateVoiceUi();
      this.toast('Spracherkennung konnte nicht gestartet werden: ' + (e?.message || e));
    }
  }

  async startMediaRecorder(baseText) {
    const cfg = getAiConfig();
    if (!cfg.apiKey) {
      this.toast('Bitte zuerst unter „Konten → KI-Vorschläge“ einen API-Key speichern.');
      this.settingsOpen = true;
      this.renderSettings();
      return;
    }

    const input = document.getElementById('chat-input');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
        .find(t => window.MediaRecorder.isTypeSupported?.(t)) || '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

      this.mediaStream = stream;
      this.mediaRecorder = recorder;
      this.audioChunks = [];
      this.voiceMode = 'recorder';
      this.listening = true;
      this.voiceStatusText = '🎙️ Aufnahme läuft… (Tippen zum Stoppen)';
      this.updateVoiceUi();

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) this.audioChunks.push(ev.data);
      };

      recorder.onstop = async () => {
        const chunks = this.audioChunks;
        const type = recorder.mimeType || mimeType || 'audio/webm';
        this.cleanupMediaStream();
        this.listening = false;
        this.mediaRecorder = null;
        this.audioChunks = [];
        this.voiceStatusText = '';
        this.updateVoiceUi();

        if (this.voiceCancelled || !chunks.length) return;
        const blob = new Blob(chunks, { type });
        this.setBusy(true, '🎙️ Sprache wird transkribiert…');
        try {
          const text = (await this.transcribeAudioBlob(blob, type)).trim();
          this.setBusy(false, '');
          if (!text) {
            this.toast('Keine Sprache erkannt.');
            return;
          }
          if (this.voiceAutoSend && !baseText) {
            this.sendMessage(text);
          } else if (input) {
            input.value = baseText ? `${baseText} ${text}` : text;
            input.focus();
          }
        } catch (err) {
          this.setBusy(false, '');
          this.toast('Transkription fehlgeschlagen: ' + (err?.message || err));
        }
      };

      recorder.start();
    } catch (e) {
      this.cleanupMediaStream();
      this.listening = false;
      this.mediaRecorder = null;
      this.voiceStatusText = '';
      this.updateVoiceUi();
      this.toast('Mikrofon-Zugriff fehlgeschlagen: ' + (e?.message || e));
    }
  }

  cleanupMediaStream() {
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(t => t.stop());
      this.mediaStream = null;
    }
  }

  stopVoiceInput(cancel = false) {
    this.voiceCancelled = !!cancel;
    if (this.speechRec) {
      try {
        if (cancel) this.speechRec.abort();
        else this.speechRec.stop();
      } catch { /* ignore */ }
    }
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch {
        this.cleanupMediaStream();
      }
    } else if (cancel) {
      this.cleanupMediaStream();
    }
    if (cancel) {
      this.listening = false;
      this.voiceStatusText = '';
      this.updateVoiceUi();
    }
  }

  async transcribeAudioBlob(blob, mimeType) {
    const cfg = getAiConfig();
    if (cfg.provider === 'openai') {
      const form = new FormData();
      const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : 'webm';
      form.append('file', blob, `voice.${ext}`);
      form.append('model', 'whisper-1');
      form.append('language', 'de');
      const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${cfg.apiKey}` },
        body: form
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error?.message || `OpenAI HTTP ${res.status}`);
      }
      const data = await res.json();
      return String(data?.text || '');
    }

    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(reader.error || new Error('Audio konnte nicht gelesen werden.'));
      reader.readAsDataURL(blob);
    });

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{
          role: 'user',
          parts: [
            { text: 'Transkribiere diese deutsche Sprachnachricht wortgetreu als reinen Text ohne Kommentare oder Anführungszeichen.' },
            { inlineData: { mimeType: mimeType.split(';')[0] || 'audio/webm', data: base64 } }
          ]
        }],
        generationConfig: { temperature: 0 }
      })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error?.message || `Gemini HTTP ${res.status}`);
    }
    const data = await res.json();
    return (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  }

  validateAndNormalizeJournalFilter(args = {}) {
    const a = args && typeof args === 'object' ? args : {};
    if (a.reset === true) {
      return { ok: true, patch: { reset: true }, expandedAccounts: [], summaryParts: ['Filter zurückgesetzt'] };
    }

    const accounts = this.getAccounts() || [];
    const validAccountMap = new Map(accounts.map(acc => [String(acc.id), acc]));
    const includeChildren = a.includeChildren !== false;
    const patch = { includeChildren };
    const summaryParts = [];
    let expandedAccounts = [];

    if (a.accounts !== undefined && a.accounts !== null) {
      const rawAccs = Array.isArray(a.accounts) ? a.accounts : [a.accounts];
      const cleaned = rawAccs.map(x => String(x ?? '').trim()).filter(Boolean);
      const invalid = cleaned.filter(id => validAccountMap.size > 0 && !validAccountMap.has(id));
      if (invalid.length) {
        return {
          ok: false,
          error: `Ungültige oder unbekannte Kontonummer(n): ${invalid.join(', ')}.`,
          invalid_accounts: invalid
        };
      }
      if (cleaned.length) {
        const expRes = expandAccountsReadOnly(cleaned, accounts, includeChildren);
        expandedAccounts = expRes.expanded;
        patch.accounts = cleaned;
        patch.expandedAccounts = expandedAccounts;
        const expLabel = cleaned.map(id => {
          const hit = expandedAccounts.find(e => e.root === id);
          return hit ? `${id} (↳ ${hit.children.length})` : id;
        }).join(', ');
        summaryParts.push(`Konten: ${expLabel}`);
      }
    }

    if (a.costCenter !== undefined && a.costCenter !== null && String(a.costCenter).trim() !== '') {
      patch.costCenter = String(a.costCenter).trim();
      summaryParts.push(`Kostenstelle: ${patch.costCenter}`);
    }
    if (a.internalOrder !== undefined && a.internalOrder !== null && String(a.internalOrder).trim() !== '') {
      patch.internalOrder = String(a.internalOrder).trim();
      summaryParts.push(`Innenauftrag: ${patch.internalOrder}`);
    }

    if (a.dateFrom !== undefined && a.dateFrom !== null && String(a.dateFrom).trim() !== '') {
      const d = String(a.dateFrom).trim();
      if (!isValidIsoDateStrict(d)) {
        return { ok: false, error: `Ungültiges Startdatum dateFrom: „${d}“ (erwartet YYYY-MM-DD).` };
      }
      patch.dateFrom = d;
    }
    if (a.dateTo !== undefined && a.dateTo !== null && String(a.dateTo).trim() !== '') {
      const d = String(a.dateTo).trim();
      if (!isValidIsoDateStrict(d)) {
        return { ok: false, error: `Ungültiges Enddatum dateTo: „${d}“ (erwartet YYYY-MM-DD).` };
      }
      patch.dateTo = d;
    }
    if (patch.dateFrom && patch.dateTo && patch.dateFrom > patch.dateTo) {
      return { ok: false, error: `Ungültiger Zeitraum: dateFrom (${patch.dateFrom}) liegt nach dateTo (${patch.dateTo}).` };
    }
    if (patch.dateFrom || patch.dateTo) {
      summaryParts.push(`Zeitraum: ${patch.dateFrom || '…'}–${patch.dateTo || '…'}`);
    }

    if (a.minAmount !== undefined && a.minAmount !== null && a.minAmount !== '') {
      const n = Number(a.minAmount);
      if (!Number.isFinite(n)) return { ok: false, error: `Ungültiger minAmount: „${a.minAmount}“.` };
      patch.minAmount = n;
    }
    if (a.maxAmount !== undefined && a.maxAmount !== null && a.maxAmount !== '') {
      const n = Number(a.maxAmount);
      if (!Number.isFinite(n)) return { ok: false, error: `Ungültiger maxAmount: „${a.maxAmount}“.` };
      patch.maxAmount = n;
    }
    if (patch.minAmount !== undefined && patch.maxAmount !== undefined && patch.minAmount > patch.maxAmount) {
      return { ok: false, error: `Ungültiger Betragsbereich: minAmount (${patch.minAmount}) > maxAmount (${patch.maxAmount}).` };
    }
    if (patch.minAmount !== undefined || patch.maxAmount !== undefined) {
      summaryParts.push(`Betrag: ${patch.minAmount ?? '0'}–${patch.maxAmount ?? '∞'} €`);
    }

    if (a.textQuery !== undefined && a.textQuery !== null && String(a.textQuery).trim() !== '') {
      patch.textQuery = String(a.textQuery).trim();
      summaryParts.push(`Suche: „${patch.textQuery}“`);
    }

    return { ok: true, patch, expandedAccounts, summaryParts };
  }

  async runTool(name, args) {
    if (!ALLOWED_TOOL_NAMES.has(name)) {
      return { error: `Unbekanntes Tool: ${name}` };
    }
    const a = args && typeof args === 'object' ? args : {};
    if (name === 'reset_journal_filters') {
      return await this.runTool('set_journal_filter', { reset: true });
    }
    if (name === 'set_journal_filter') {
      this.setBusy(true, '🔎 Journal-Filter wird angewendet…');
      const check = this.validateAndNormalizeJournalFilter(a);
      if (!check.ok) {
        return { error: check.error, ...(check.invalid_accounts ? { invalid_accounts: check.invalid_accounts } : {}) };
      }
      if (!this.onApplyJournalFilter) {
        return { error: 'Journal-Filter-Schnittstelle ist derzeit nicht verfügbar.' };
      }
      const source = check.patch.reset ? 'manual' : 'ai';
      const res = await this.onApplyJournalFilter(check.patch, source);
      const matched = typeof res?.matchedCount === 'number' ? res.matchedCount : null;
      const summary = check.patch.reset
        ? 'Journal-Filter zurückgesetzt'
        : `Filter gesetzt${check.summaryParts.length ? ': ' + check.summaryParts.join(' · ') : ''}${matched !== null ? ` (${matched} Treffer)` : ''}`;
      this._turnFilterAction = {
        reset: Boolean(check.patch.reset),
        summary,
        matchedCount: matched,
        expandedAccounts: check.expandedAccounts
      };
      return {
        ok: true,
        reset: Boolean(check.patch.reset),
        source,
        matchedCount: matched,
        expandedAccounts: check.expandedAccounts,
        appliedFilters: res?.appliedFilters || check.patch
      };
    }
    if (name === 'timeline_by_date') {
      this.setBusy(true, '📍 Timeline-Datum wird abgefragt…');
      const key = window.FinTimeline.getTimelineSyncKey();
      return await window.FinTimeline.queryTimelineByDate(this.sb, key, {
        date: a.date,
        fromDate: a.from_date,
        toDate: a.to_date
      });
    }
    if (name === 'timeline_search_place') {
      this.setBusy(true, `📍 Suche Ort „${String(a.query || '').slice(0, 24)}“…`);
      const key = window.FinTimeline.getTimelineSyncKey();
      return await window.FinTimeline.searchTimelineByPlace(this.sb, key, {
        query: a.query,
        fromDate: a.from_date,
        toDate: a.to_date,
        limit: a.limit || 30
      });
    }
    if (name === 'ledger_search_documents') {
      this.setBusy(true, '📒 Belege werden durchsucht…');
      return await this.queryLedgerDocuments(a);
    }
    if (name === 'ledger_summary') {
      this.setBusy(true, '📒 Ausgabenübersicht wird berechnet…');
      return await this.queryLedgerSummary(a);
    }
    if (name === 'ledger_list_cost_objects') {
      this.setBusy(true, '🏷️ Innenaufträge & Kostenstellen werden geladen…');
      return await this.queryCostObjects(a);
    }
    if (name === 'ledger_cost_object_summary') {
      this.setBusy(true, '🏷️ Kosten des Kontierungsobjekts werden berechnet…');
      return await this.queryCostObjectSummary(a);
    }
    return { error: `Unbekanntes Tool: ${name}` };
  }

  async loadCostObjectsList() {
    const { data, error } = await this.sb.from('fin_cost_objects').select('*').order('code');
    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205' || /fin_cost_objects/i.test(error.message || '')) {
        return { available: false, rows: [] };
      }
      throw error;
    }
    return { available: true, rows: data || [] };
  }

  async queryCostObjects({ query = '', type = '', include_closed = true } = {}) {
    const { available, rows } = await this.loadCostObjectsList();
    if (!available) return { error: 'Kontierungsobjekte (fin_cost_objects) sind in der Datenbank nicht eingerichtet.' };

    const byId = new Map(rows.map(o => [o.id, o]));
    const needle = String(query || '').trim().toLowerCase();
    const typeFilter = String(type || '').trim().toUpperCase();
    const showClosed = include_closed !== false;

    const filtered = rows.filter(o => {
      if (!showClosed && o.status === 'CLOSED') return false;
      if (typeFilter && String(o.type || '').toUpperCase() !== typeFilter) return false;
      if (needle) {
        const parent = o.parent_cost_object_id ? byId.get(o.parent_cost_object_id) : null;
        const period = o.period_year
          ? (o.period_month ? `${String(o.period_month).padStart(2, '0')}/${o.period_year}` : String(o.period_year))
          : '';
        const hay = [o.code, o.name, parent?.code, parent?.name, period].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });

    return {
      totalMatched: filtered.length,
      cost_objects: filtered.map(o => {
        const parent = o.parent_cost_object_id ? byId.get(o.parent_cost_object_id) : null;
        return {
          id: o.id,
          code: o.code,
          name: o.name,
          type: o.type,
          status: o.status,
          parent_cost_object_id: o.parent_cost_object_id || null,
          parent_code: parent?.code || null,
          parent_name: parent?.name || null,
          period_year: o.period_year ?? null,
          period_month: o.period_month ?? null,
          total_budget: o.total_budget != null ? Number(o.total_budget) : null,
          monthly_budget: o.monthly_budget != null ? Number(o.monthly_budget) : null,
          annual_budget: o.annual_budget != null ? Number(o.annual_budget) : null,
          valid_from: o.valid_from || null,
          valid_to: o.valid_to || null
        };
      })
    };
  }

  async queryCostObjectSummary({ cost_object_id = '', query = '', from_date = '', to_date = '' } = {}) {
    const { available, rows } = await this.loadCostObjectsList();
    if (!available) return { error: 'Kontierungsobjekte (fin_cost_objects) sind in der Datenbank nicht eingerichtet.' };

    const idInput = String(cost_object_id || '').trim();
    const needle = String(query || '').trim().toLowerCase();
    let target = idInput
      ? rows.find(o => o.id === idInput || String(o.code || '').toLowerCase() === idInput.toLowerCase())
      : null;

    if (!target && needle) {
      const matches = rows.filter(o =>
        [o.code, o.name].filter(Boolean).join(' ').toLowerCase().includes(needle)
      );
      const exact = matches.find(o =>
        String(o.name || '').toLowerCase() === needle || String(o.code || '').toLowerCase() === needle
      );
      if (exact) target = exact;
      else if (matches.length === 1) target = matches[0];
      else if (matches.length > 1) {
        return {
          ambiguous: true,
          message: 'Mehrere passende Kontierungsobjekte gefunden. Bitte anhand von cost_object_id auswählen.',
          matches: matches.map(o => ({
            id: o.id, code: o.code, name: o.name, type: o.type, status: o.status,
            period_year: o.period_year ?? null, period_month: o.period_month ?? null
          }))
        };
      }
    }

    if (!target) {
      return { found: false, cost_object: null, total_expense_eur: 0, item_count: 0, items: [] };
    }

    const childOrders = target.type === 'COST_CENTER'
      ? rows.filter(o => o.type === 'INTERNAL_ORDER' && o.parent_cost_object_id === target.id)
      : [];
    const targetIds = [target.id, ...childOrders.map(c => c.id)];
    const objMap = new Map(rows.map(o => [o.id, o]));

    const allRows = [];
    for (let from = 0; from < 10000; from += 1000) {
      const res = await this.sb
        .from('fin_document_items')
        .select('id, account_id, amount, description, cost_object_id, accrual_months, fin_documents!inner ( id, posting_date, status, total_amount, fin_merchants ( name ) )')
        .in('cost_object_id', targetIds)
        .neq('fin_documents.status', 'reversed')
        .range(from, from + 999);
      if (res.error) throw res.error;
      const page = res.data || [];
      allRows.push(...page);
      if (page.length < 1000) break;
    }

    const accounts = this.getAccounts() || [];
    const accMap = new Map(accounts.map(a => [String(a.id), a]));
    const finPrivacy = typeof window !== 'undefined' ? window.FinPrivacy : null;
    const hideVape = !!finPrivacy?.isVapeHidden?.();
    const hasFrom = /^\d{4}-\d{2}-\d{2}$/.test(from_date);
    const hasTo = /^\d{4}-\d{2}-\d{2}$/.test(to_date);

    const visibleItems = allRows.filter(it => {
      const acc = accMap.get(String(it.account_id || ''));
      if (hideVape && finPrivacy?.isVapeAccount?.(it.account_id, acc?.name || '')) return false;
      return true;
    });

    const summarizeItems = (list) => {
      let expense = 0;
      let revenue = 0;
      const byAcc = new Map();
      const byChild = new Map();
      for (const it of list) {
        const accId = String(it.account_id || '');
        const acc = accMap.get(accId);
        const cls = acc?.account_class || '';
        const amt = Number(it.amount || 0);
        const isExpense = cls === 'EXPENSE' || cls === 'expense' || (!cls && /^4/.test(accId));
        const isIncome = cls === 'REVENUE' || cls === 'INCOME' || cls === 'income' || (!cls && /^3/.test(accId));
        if (isExpense) {
          expense += amt;
          byAcc.set(accId, (byAcc.get(accId) || 0) + amt);
          if (childOrders.length) {
            byChild.set(it.cost_object_id, (byChild.get(it.cost_object_id) || 0) + amt);
          }
        } else if (isIncome) {
          revenue += -amt;
        }
      }
      return {
        expense: Number(expense.toFixed(2)),
        revenue: Number(revenue.toFixed(2)),
        byAcc: [...byAcc.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([id, sum]) => ({ account_id: id, account_name: accMap.get(id)?.name || id, amount_eur: Number(sum.toFixed(2)) })),
        byChild: [...byChild.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([id, sum]) => {
            const co = objMap.get(id);
            return { id, code: co?.code || '', name: co?.name || id, amount_eur: Number(sum.toFixed(2)) };
          })
      };
    };

    const filteredItems = (hasFrom || hasTo)
      ? visibleItems.filter(it => {
          const d = it.fin_documents?.posting_date || '';
          if (hasFrom && d < from_date) return false;
          if (hasTo && d > to_date) return false;
          return true;
        })
      : visibleItems;

    filteredItems.sort((a, b) => {
      const da = a.fin_documents?.posting_date || '';
      const db = b.fin_documents?.posting_date || '';
      return da !== db ? da.localeCompare(db) : String(a.id).localeCompare(String(b.id));
    });

    const summary = summarizeItems(filteredItems);
    const allSummary = (hasFrom || hasTo) ? summarizeItems(visibleItems) : summary;
    const maxItems = 60;

    return {
      found: true,
      cost_object: {
        id: target.id,
        code: target.code,
        name: target.name,
        type: target.type,
        status: target.status,
        period_year: target.period_year ?? null,
        period_month: target.period_month ?? null,
        total_budget: target.total_budget != null ? Number(target.total_budget) : null,
        monthly_budget: target.monthly_budget != null ? Number(target.monthly_budget) : null,
        annual_budget: target.annual_budget != null ? Number(target.annual_budget) : null
      },
      includes_child_orders: childOrders.map(c => ({ id: c.id, code: c.code, name: c.name })),
      date_filter: (hasFrom || hasTo) ? { from_date: from_date || null, to_date: to_date || null } : null,
      item_count: filteredItems.length,
      total_expense_eur: summary.expense,
      total_revenue_eur: summary.revenue,
      ...(hasFrom || hasTo ? {
        all_dates_item_count: visibleItems.length,
        all_dates_expense_eur: allSummary.expense
      } : {}),
      by_account: summary.byAcc,
      ...(summary.byChild.length ? { by_child_order: summary.byChild } : {}),
      truncated: filteredItems.length > maxItems,
      items: filteredItems.slice(0, maxItems).map(it => {
        const co = objMap.get(it.cost_object_id);
        return {
          date: it.fin_documents?.posting_date || '',
          merchant: it.fin_documents?.fin_merchants?.name || '(ohne Händler)',
          account_id: it.account_id,
          account_name: accMap.get(String(it.account_id))?.name || it.account_id,
          amount_eur: Number(it.amount || 0),
          description: it.description || '',
          cost_object_code: co?.code || '',
          cost_object_name: co?.name || '',
          accrual_months: it.accrual_months || 1
        };
      })
    };
  }

  async queryLedgerDocuments({ query = '', from_date = '', to_date = '', account_id = '', status = '', limit = 25 }) {
    const accMap = new Map((this.getAccounts() || []).map(a => [String(a.id), a.name]));
    const maxRows = Math.max(1, Math.min(60, Number(limit) || 25));
    const needle = String(query || '').trim().toLowerCase();
    const accFilter = String(account_id || '').trim();
    if (accFilter && window.FinPrivacy?.isVapeHidden() && window.FinPrivacy?.isVapeAccount(accFilter, accMap.get(accFilter) || '')) {
      return { totalMatched: 0, truncated: false, documents: [] };
    }

    const buildQuery = () => {
      let q = this.sb
        .from('fin_documents')
        .select('id, posting_date, total_amount, status, source, fin_merchants ( name ), fin_document_items ( account_id, amount, description )')
        .neq('status', 'reversed')
        .order('posting_date', { ascending: false })
        .order('id');

      if (/^\d{4}-\d{2}-\d{2}$/.test(from_date)) q = q.gte('posting_date', from_date);
      if (/^\d{4}-\d{2}-\d{2}$/.test(to_date)) q = q.lte('posting_date', to_date);
      if (status === 'open' || status === 'cleared') q = q.eq('status', status);
      return q;
    };

    let data;
    if (!needle && !accFilter) {
      const res = await buildQuery().limit(maxRows);
      if (res.error) throw res.error;
      data = res.data || [];
    } else {
      data = [];
      for (let from = 0; from < 10000; from += 1000) {
        const res = await buildQuery().range(from, from + 999);
        if (res.error) throw res.error;
        const page = res.data || [];
        data.push(...page);
        if (page.length < 1000) break;
      }
    }

    const visibleData = window.FinPrivacy?.filterDocs ? window.FinPrivacy.filterDocs(data || []) : (data || []);
    const filtered = visibleData.filter(doc => {
      const merchant = doc.fin_merchants?.name || '';
      const items = doc.fin_document_items || [];
      if (accFilter && !items.some(it => String(it.account_id) === accFilter)) return false;
      if (needle) {
        const hay = [merchant, ...items.map(it => it.description || '')].join(' ').toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });

    return {
      totalMatched: filtered.length,
      truncated: filtered.length > maxRows,
      documents: filtered.slice(0, maxRows).map(doc => ({
        date: doc.posting_date,
        merchant: doc.fin_merchants?.name || '(ohne Händler)',
        total_amount: Number(doc.total_amount || 0),
        status: doc.status,
        items: (doc.fin_document_items || []).map(it => ({
          account_id: it.account_id,
          account_name: accMap.get(String(it.account_id)) || it.account_id,
          amount: Number(it.amount || 0),
          description: it.description || ''
        }))
      }))
    };
  }

  async queryLedgerSummary({ from_date, to_date }) {
    const accounts = this.getAccounts() || [];
    const accMap = new Map(accounts.map(a => [String(a.id), a]));
    const buildQuery = () => {
      let q = this.sb
        .from('fin_documents')
        .select('id, posting_date, status, fin_merchants ( name ), fin_document_items ( account_id, amount )')
        .neq('status', 'reversed')
        .order('posting_date', { ascending: false })
        .order('id');
      if (/^\d{4}-\d{2}-\d{2}$/.test(from_date)) q = q.gte('posting_date', from_date);
      if (/^\d{4}-\d{2}-\d{2}$/.test(to_date)) q = q.lte('posting_date', to_date);
      return q;
    };

    const data = [];
    for (let from = 0; from < 10000; from += 1000) {
      const res = await buildQuery().range(from, from + 999);
      if (res.error) throw res.error;
      const page = res.data || [];
      data.push(...page);
      if (page.length < 1000) break;
    }

    let income = 0;
    let expense = 0;
    const byAcc = new Map();
    const byMerchant = new Map();

    const visibleData = window.FinPrivacy?.filterDocs ? window.FinPrivacy.filterDocs(data || []) : (data || []);
    for (const doc of visibleData) {
      const merchant = doc.fin_merchants?.name || '(ohne Händler)';
      for (const it of doc.fin_document_items || []) {
        const id = String(it.account_id || '');
        const acc = accMap.get(id);
        const cls = acc?.account_class || '';
        const amt = Number(it.amount || 0);
        const isExpense = cls === 'EXPENSE' || (!cls && /^4/.test(id));
        const isIncome = cls === 'INCOME' || (!cls && /^3/.test(id));
        if (isExpense && amt > 0) {
          expense += amt;
          byAcc.set(id, (byAcc.get(id) || 0) + amt);
          byMerchant.set(merchant, (byMerchant.get(merchant) || 0) + amt);
        } else if (isIncome && amt < 0) {
          income += Math.abs(amt);
        }
      }
    }

    const topAccounts = [...byAcc.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([id, sum]) => ({ account_id: id, name: accMap.get(id)?.name || id, amount: Number(sum.toFixed(2)) }));

    const topMerchants = [...byMerchant.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name, sum]) => ({ merchant: name, amount: Number(sum.toFixed(2)) }));

    return {
      from_date,
      to_date,
      document_count: (data || []).length,
      income_eur: Number(income.toFixed(2)),
      expense_eur: Number(expense.toFixed(2)),
      net_eur: Number((income - expense).toFixed(2)),
      top_expense_accounts: topAccounts,
      top_merchants: topMerchants
    };
  }

  buildSystemPrompt() {
    return [
      'Du bist Stash-Chat, ein präziser deutscher Assistent in der Finanz- und Alltags-App Stash.',
      `Heutiges Datum: ${localTodayIso()}.`,
      'Du hast Live-Zugriff auf:',
      '1. Google-Timeline-Standortdaten (`public.timeline_visits`) über `timeline_by_date` und `timeline_search_place` (mit `sync_key`).',
      '2. Das Stash-Hauptbuch über `ledger_search_documents` und `ledger_summary`.',
      '3. Kostenstellen, Innenaufträge & Profit Center (`fin_cost_objects`) über `ledger_list_cost_objects` und `ledger_cost_object_summary`.',
      '4. Interaktive Journal-Filter über `set_journal_filter` (mit `accounts`, `includeChildren`, `costCenter`, `internalOrder`, `dateFrom`, `dateTo`, `minAmount`, `maxAmount`, `textQuery`, `reset`) und `reset_journal_filters`.',
      'Regeln:',
      '- Rufe bei Fragen nach Orten, Besuchen, Daten, Innenaufträgen oder Ausgaben immer zuerst die passenden Live-Tools auf und erfinde niemals Orte, Uhrzeiten oder Beträge.',
      '- Wenn der Nutzer Buchungen im Journal filtern, anzeigen oder einschränken möchte (z. B. „Zeige mir alle Freizeit-Ausgaben“ oder „Filtere auf Köln im November“), rufe `set_journal_filter` auf (bei Sammelkonten wie 4500 mit `includeChildren: true`). Zum Zurücksetzen rufe `reset_journal_filters` auf.',
      '- Bei Fragen zu Reisen, Projekten, Events oder Innenaufträgen (z. B. „Wie viel hat mich … gekostet?“) zuerst mit `ledger_list_cost_objects` das passende Objekt suchen (inkl. abgeschlossener Objekte) und dann mit `ledger_cost_object_summary` (zunächst ohne `from_date`/`to_date`, damit auch vorab bezahlte Buchungen wie Zug/Hotel erfasst werden) die Gesamtkosten und Einzelpositionen abrufen.',
      '- Timeline-Einträge enthalten oft ein automatisch aufgelöstes Feld `address` (Straße/Ort). Nenne immer diese Adresse/den Ortsnamen statt roher Koordinaten (Koordinaten nur falls `address` leer ist).',
      '- Kombiniere bei Bedarf beide Quellen (z. B. erst Belegdatum per `ledger_search_documents` finden, dann `timeline_by_date` für dieses Datum abrufen).',
      '- Bei Häufigkeits- oder Besuchsfragen zu Geschäften/Restaurants (z. B. „Wie oft war ich bei …?“) prüfe sowohl `ledger_search_documents` (Anzahl über `totalMatched`) als auch – falls ein `sync_key` vorhanden ist – `timeline_search_place` und nenne beide Zahlen transparent, falls sie voneinander abweichen.',
      '- Antworte kurz, klar und auf Deutsch mit konkreten Daten, Uhrzeiten (HH:MM–HH:MM), Dauer und Euro-Beträgen.'
    ].join('\n');
  }

  async sendMessage(text) {
    const cfg = getAiConfig();
    if (!cfg.apiKey) {
      this.toast('Bitte zuerst unter „Konten → KI-Vorschläge“ einen API-Key speichern.');
      this.settingsOpen = true;
      this.renderSettings();
      return;
    }

    this.messages.push({ role: 'user', text });
    this._turnFilterAction = null;
    this.renderMessages();
    this.setBusy(true, 'Denke nach…');

    try {
      const reply = cfg.provider === 'openai'
        ? await this.runOpenAiLoop(cfg)
        : await this.runGeminiLoop(cfg);
      const msg = { role: 'assistant', text: reply || '(Keine Antwort erhalten)' };
      if (this._turnFilterAction) msg.filterAction = this._turnFilterAction;
      this.messages.push(msg);
    } catch (e) {
      this.messages.push({ role: 'assistant', text: `Fehler: ${e?.message || e}` });
    } finally {
      this._turnFilterAction = null;
      this.setBusy(false, '');
      this.renderMessages();
    }
  }

  async runGeminiLoop(cfg) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
    const contents = this.messages.slice(-14).map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.text }]
    }));

    for (let round = 0; round < 5; round++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 25000);
      let data;
      try {
        const res = await fetch(url, {
          method: 'POST',
          signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: this.buildSystemPrompt() }] },
            tools: [{ functionDeclarations: TOOL_SPECS }],
            contents,
            generationConfig: { temperature: 0.2 }
          })
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err?.error?.message || `Gemini HTTP ${res.status}`);
        }
        data = await res.json();
      } catch (e) {
        if (e.name === 'AbortError') throw new Error('Zeitüberschreitung bei KI-Anfrage (25 s).');
        throw e;
      } finally {
        clearTimeout(timer);
      }

      const parts = data?.candidates?.[0]?.content?.parts || [];
      const calls = parts.filter(p => p.functionCall);
      if (!calls.length) {
        return parts.map(p => p.text || '').join('').trim();
      }

      contents.push({ role: 'model', parts });
      const responseParts = [];
      for (const p of calls) {
        let result;
        try {
          result = await this.runTool(p.functionCall.name, p.functionCall.args || {});
        } catch (err) {
          result = { error: err?.message || String(err) };
        }
        responseParts.push({
          functionResponse: {
            name: p.functionCall.name,
            response: { result }
          }
        });
      }
      contents.push({ role: 'user', parts: responseParts });
      this.setBusy(true, 'Antwort wird formuliert…');
    }
    return 'Maximale Anzahl an Tool-Abfragen erreicht. Bitte Frage etwas enger eingrenzen.';
  }

  async runOpenAiLoop(cfg) {
    const messages = [
      { role: 'system', content: this.buildSystemPrompt() },
      ...this.messages.slice(-14).map(m => ({ role: m.role, content: m.text }))
    ];
    const tools = TOOL_SPECS.map(t => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters }
    }));

    for (let round = 0; round < 5; round++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 25000);
      let data;
      try {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          signal: ctrl.signal,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${cfg.apiKey}`
          },
          body: JSON.stringify({
            model: cfg.model,
            temperature: 0.2,
            tools,
            messages
          })
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err?.error?.message || `OpenAI HTTP ${res.status}`);
        }
        data = await res.json();
      } catch (e) {
        if (e.name === 'AbortError') throw new Error('Zeitüberschreitung bei KI-Anfrage (25 s).');
        throw e;
      } finally {
        clearTimeout(timer);
      }

      const msg = data?.choices?.[0]?.message;
      if (!msg) return '';
      if (!msg.tool_calls || !msg.tool_calls.length) {
        return String(msg.content || '').trim();
      }

      messages.push(msg);
      for (const tc of msg.tool_calls) {
        let args = {};
        try { args = JSON.parse(tc.function?.arguments || '{}'); } catch { args = {}; }
        let result;
        try {
          result = await this.runTool(tc.function?.name, args);
        } catch (err) {
          result = { error: err?.message || String(err) };
        }
        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(result)
        });
      }
      this.setBusy(true, 'Antwort wird formuliert…');
    }
    return 'Maximale Anzahl an Tool-Abfragen erreicht. Bitte Frage etwas enger eingrenzen.';
  }
}
