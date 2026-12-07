// chatView.js – Schwebender Stash-Chat mit Live-Zugriff auf public.timeline_visits & Hauptbuch
import { getAiConfig, AI_DEFAULTS } from './aiSuggest.js?v=20261207-187';
import { saveTimelineSyncKeyToProfile } from './profile.js?v=20261207-187';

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
  }
];

const MIC_ICON_SVG = `<svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>`;
const STOP_ICON_SVG = `<svg class="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>`;

export class ChatController {
  constructor(sb, toast, getAccounts) {
    this.sb = sb;
    this.toast = toast;
    this.getAccounts = getAccounts;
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
      <div id="stash-chat-fab-group" class="hidden fixed bottom-5 right-5 z-[60] flex items-center gap-2.5">
        <button type="button" id="stash-chat-mic-fab" aria-label="Stash-Chat per Spracheingabe öffnen" title="Spracheingabe starten"
          class="w-12 h-12 rounded-2xl bg-zinc-900/95 hover:bg-zinc-800 border border-emerald-500/40 text-emerald-400 shadow-xl shadow-black/60 transition transform hover:scale-105 active:scale-95 flex items-center justify-center">
          ${MIC_ICON_SVG}
        </button>
        <button type="button" id="stash-chat-fab" aria-label="Stash-Chat öffnen" title="Stash-Chat"
          class="w-14 h-14 rounded-2xl bg-gradient-to-br from-emerald-400 to-teal-500 hover:from-emerald-300 hover:to-teal-400 text-zinc-950 shadow-xl shadow-emerald-500/25 transition transform hover:scale-105 active:scale-95 flex items-center justify-center">
          <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14"/>
          </svg>
        </button>
      </div>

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
            <button type="button" id="chat-sync-save" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium shrink-0">Speichern</button>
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
            class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium disabled:opacity-40 disabled:cursor-not-allowed shrink-0">
            Senden
          </button>
        </form>
      </section>
    `;
    document.body.appendChild(wrap);

    document.getElementById('stash-chat-fab').onclick = () => this.toggleOpen();
    document.getElementById('stash-chat-mic-fab').onclick = () => {
      if (this.listening) {
        this.stopVoiceInput(false);
        return;
      }
      if (!this.open) this.toggleOpen(true);
      this.startVoiceInput({ autoSend: true });
    };
    document.getElementById('chat-mic').onclick = () => this.toggleVoiceInput({ autoSend: true });
    document.getElementById('chat-btn-close').onclick = () => this.toggleOpen(false);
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
    const fabGroup = document.getElementById('stash-chat-fab-group');
    const drawer = document.getElementById('stash-chat-drawer');
    if (!this.visible) {
      this.stopVoiceInput(true);
      this.open = false;
      fabGroup?.classList.add('hidden');
      drawer?.classList.add('hidden');
      return;
    }
    fabGroup?.classList.remove('hidden');
    drawer?.classList.toggle('hidden', !this.open);
    this.renderSettings();
    this.renderMessages();
  }

  toggleOpen(force) {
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
        'Wann war ich zuletzt bei REWE?',
        'Ausgaben der letzten 7 Tage'
      ];
      box.innerHTML = `
        <div class="bg-zinc-950/70 border border-zinc-800/80 rounded-xl p-3 space-y-2 text-xs text-zinc-300">
          <p class="font-medium text-zinc-100">Frag mich zu deiner Timeline oder deinen Finanzen.</p>
          <p class="text-zinc-400">Live-Zugriff auf <code class="text-emerald-300">timeline_visits</code> (Datum &amp; Ortssuche) sowie deine Stash-Belege.</p>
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

    box.innerHTML = this.messages.map(m => {
      if (m.role === 'user') {
        return `<div class="flex justify-end"><div class="max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2 bg-emerald-600/25 border border-emerald-500/30 text-zinc-100 leading-relaxed">${formatChatText(m.text)}</div></div>`;
      }
      return `<div class="flex justify-start"><div class="max-w-[92%] rounded-2xl rounded-bl-sm px-3.5 py-2 bg-zinc-800/90 border border-zinc-700/60 text-zinc-200 leading-relaxed">${formatChatText(m.text)}</div></div>`;
    }).join('');
    box.scrollTop = box.scrollHeight;
  }

  updateStatusBar() {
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
    const sendBtn = document.getElementById('chat-send');
    const micBtn = document.getElementById('chat-mic');
    if (sendBtn) sendBtn.disabled = busy;
    if (micBtn) micBtn.disabled = busy;
    this.updateStatusBar();
  }

  updateVoiceUi() {
    const micBtn = document.getElementById('chat-mic');
    const micFab = document.getElementById('stash-chat-mic-fab');
    if (micBtn) {
      micBtn.innerHTML = this.listening ? STOP_ICON_SVG : MIC_ICON_SVG;
      micBtn.setAttribute('aria-label', this.listening ? 'Spracheingabe stoppen' : 'Spracheingabe starten');
      micBtn.title = this.listening ? 'Aufnahme stoppen' : 'Spracheingabe';
      micBtn.className = this.listening
        ? 'p-2 rounded-xl bg-rose-600 hover:bg-rose-500 border border-rose-400 text-white animate-pulse transition shrink-0 flex items-center justify-center'
        : 'p-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 hover:text-emerald-400 disabled:opacity-40 disabled:cursor-not-allowed transition shrink-0 flex items-center justify-center';
    }
    if (micFab) {
      micFab.innerHTML = this.listening ? STOP_ICON_SVG : MIC_ICON_SVG;
      micFab.setAttribute('aria-label', this.listening ? 'Spracheingabe stoppen' : 'Stash-Chat per Spracheingabe öffnen');
      micFab.title = this.listening ? 'Aufnahme stoppen' : 'Spracheingabe starten';
      micFab.className = this.listening
        ? 'w-12 h-12 rounded-2xl bg-rose-600 hover:bg-rose-500 border border-rose-400 text-white shadow-xl shadow-rose-500/30 animate-pulse transition transform hover:scale-105 active:scale-95 flex items-center justify-center'
        : 'w-12 h-12 rounded-2xl bg-zinc-900/95 hover:bg-zinc-800 border border-emerald-500/40 text-emerald-400 shadow-xl shadow-black/60 transition transform hover:scale-105 active:scale-95 flex items-center justify-center';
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
      if (code === 'no-speech') {
        this.toast('Keine Sprache erkannt.');
      } else if (code === 'not-allowed' || code === 'service-not-allowed') {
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

  async runTool(name, args) {
    const a = args && typeof args === 'object' ? args : {};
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
    return { error: `Unbekanntes Tool: ${name}` };
  }

  async queryLedgerDocuments({ query = '', from_date = '', to_date = '', account_id = '', status = '', limit = 25 }) {
    const accMap = new Map((this.getAccounts() || []).map(a => [String(a.id), a.name]));
    const maxRows = Math.max(1, Math.min(60, Number(limit) || 25));
    const needle = String(query || '').trim().toLowerCase();
    const accFilter = String(account_id || '').trim();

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

    const filtered = (data || []).filter(doc => {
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

    for (const doc of data || []) {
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
      'Regeln:',
      '- Rufe bei Fragen nach Orten, Besuchen, Daten oder Ausgaben immer zuerst die passenden Live-Tools auf und erfinde niemals Orte, Uhrzeiten oder Beträge.',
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
    this.renderMessages();
    this.setBusy(true, 'Denke nach…');

    try {
      const reply = cfg.provider === 'openai'
        ? await this.runOpenAiLoop(cfg)
        : await this.runGeminiLoop(cfg);
      this.messages.push({ role: 'assistant', text: reply || '(Keine Antwort erhalten)' });
    } catch (e) {
      this.messages.push({ role: 'assistant', text: `Fehler: ${e?.message || e}` });
    } finally {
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
