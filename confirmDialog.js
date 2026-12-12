// confirmDialog.js – Bestätigungsdialog im App-Design (ersetzt window.confirm). Liefert ein Promise<boolean>.
const BTN = 'px-4 py-2 text-sm rounded-xl font-medium transition focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-zinc-900';
let current = null;

/**
 * confirmDialog({ title, message, confirmLabel, cancelLabel, danger })
 * danger: roter Bestätigen-Knopf, Fokus startet auf „Abbrechen“ (versehentliches Enter löscht nichts).
 * Nachrichtentext wird nie als HTML interpretiert; Zeilenumbrüche (\n) bleiben erhalten.
 */
export function confirmDialog({ title = 'Bitte bestätigen', message = '', confirmLabel = 'Bestätigen', cancelLabel = 'Abbrechen', danger = false } = {}) {
  if (current) current.close(false);
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-[90] bg-black/80 backdrop-blur-sm flex stash-modal-backdrop justify-center';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');

    const card = document.createElement('div');
    card.className = 'bg-zinc-900 border border-zinc-800 stash-sheet w-full max-w-sm p-5 text-zinc-100 shadow-2xl';

    const h = document.createElement('h3');
    h.className = 'text-base font-semibold text-white';
    h.textContent = title;
    const p = document.createElement('p');
    p.className = 'mt-2 text-sm text-zinc-300 whitespace-pre-line break-words';
    p.textContent = message;

    const row = document.createElement('div');
    row.className = 'mt-5 flex justify-end gap-2';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = `${BTN} bg-zinc-800 hover:bg-zinc-700 text-zinc-300 focus:ring-zinc-500`;
    cancel.textContent = cancelLabel;
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = `${BTN} ${danger ? 'bg-red-600 hover:bg-red-500 text-white focus:ring-red-500' : 'stash-brand-grad font-semibold hover:opacity-90 focus:ring-teal-500'}`;
    ok.textContent = confirmLabel;
    row.append(cancel, ok);
    card.append(h, p, row);
    overlay.append(card);

    const close = (result) => {
      if (current?.overlay !== overlay) return;
      current = null;
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); }
      else if (e.key === 'Tab') { // Fokus im Dialog halten
        e.preventDefault();
        (document.activeElement === ok ? cancel : ok).focus();
      }
    };
    cancel.addEventListener('click', () => close(false));
    ok.addEventListener('click', () => close(true));
    overlay.addEventListener('click', (e) => { e.stopPropagation(); if (e.target === overlay) close(false); });
    document.addEventListener('keydown', onKey, true);

    current = { overlay, close };
    document.body.appendChild(overlay);
    (danger ? cancel : ok).focus();
  });
}
