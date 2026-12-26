// =====================================================================
// capture.js – Zentraler Unified-Capture-Helper für Stash
// Einheitliche Erfassung über Kamera, Galerie / Fotos und Dokument / PDF
// für alle Bilderfassungs- und Beleg-Upload-Stellen der App.
// =====================================================================

import { computeFileHash } from './dms.js?v=20261226-003';

export const DEFAULT_MAX_BYTES = 20 * 1024 * 1024; // 20 MB

export const CAPTURE_ACCEPT = Object.freeze({
  camera: 'image/*',
  gallery: 'image/*',
  document: '.pdf,application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif'
});

export const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif'
]);

export const ALLOWED_PDF_MIMES = new Set([
  'application/pdf'
]);

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|heic|heif)$/i;
const PDF_EXT_RE = /\.pdf$/i;

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

/**
 * Erkennt den Dateityp robust über MIME-Type mit Dateiendungs-Fallback
 * (manche Browser liefern bei HEIC/PDF einen leeren file.type).
 */
export function detectCaptureKind(file) {
  if (!file) return 'unknown';
  const mime = String(file.type || '').trim().toLowerCase();
  const name = String(file.name || '').trim();
  if (ALLOWED_PDF_MIMES.has(mime) || (!mime && PDF_EXT_RE.test(name)) || PDF_EXT_RE.test(name) && mime === 'application/octet-stream') {
    return 'pdf';
  }
  if (ALLOWED_IMAGE_MIMES.has(mime) || mime.startsWith('image/') || (!mime && IMAGE_EXT_RE.test(name)) || IMAGE_EXT_RE.test(name) && mime === 'application/octet-stream') {
    return 'image';
  }
  return 'unknown';
}

/**
 * Normalisiert den MIME-Type anhand von file.type oder Dateiendung.
 */
export function resolveCaptureMime(file) {
  const raw = String(file?.type || '').trim().toLowerCase();
  if (raw && raw !== 'application/octet-stream') return raw;
  const name = String(file?.name || '').trim().toLowerCase();
  if (name.endsWith('.pdf')) return 'application/pdf';
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.webp')) return 'image/webp';
  if (name.endsWith('.heic')) return 'image/heic';
  if (name.endsWith('.heif')) return 'image/heif';
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
  return raw || 'application/octet-stream';
}

/**
 * Validiert eine erfasste Datei (Typ, Größe, Leere).
 */
export function validateCaptureFile(file, { allowPdf = true, maxBytes = DEFAULT_MAX_BYTES } = {}) {
  if (!file) {
    return { ok: false, error: 'Keine Datei ausgewählt.', kind: 'unknown', mimeType: '', size: 0 };
  }
  const size = Math.max(0, Number(file.size) || 0);
  if (size <= 0) {
    return { ok: false, error: 'Die ausgewählte Datei ist leer.', kind: 'unknown', mimeType: '', size: 0 };
  }
  if (maxBytes > 0 && size > maxBytes) {
    const maxMb = Math.round(maxBytes / (1024 * 1024));
    return {
      ok: false,
      error: `Datei ist zu groß (${(size / (1024 * 1024)).toFixed(1)} MB). Maximal erlaubt: ${maxMb} MB.`,
      kind: 'unknown',
      mimeType: resolveCaptureMime(file),
      size
    };
  }
  const kind = detectCaptureKind(file);
  const mimeType = resolveCaptureMime(file);
  if (kind === 'pdf' && !allowPdf) {
    return {
      ok: false,
      error: 'Bitte eine Bilddatei (JPG, PNG, WebP, HEIC) auswählen – PDF wird hier nicht unterstützt.',
      kind,
      mimeType,
      size
    };
  }
  if (kind === 'unknown') {
    const hint = allowPdf ? 'JPG, PNG, WebP, HEIC oder PDF' : 'JPG, PNG, WebP oder HEIC';
    return {
      ok: false,
      error: `Nicht unterstütztes Dateiformat (${mimeType || 'unbekannt'}). Erlaubt: ${hint}.`,
      kind,
      mimeType,
      size
    };
  }
  return { ok: true, kind, mimeType, size };
}

/**
 * Baut die Attribute für ein verstecktes File-Input entsprechend der gewählten Quelle.
 * Hinweis: Nur 'camera' setzt das `capture`-Attribut; Galerie und Dokument lassen es weg,
 * damit mobile Browser nicht zwangsweise die Kamera öffnen.
 */
export function buildInputAttrs(source, { facing = 'environment' } = {}) {
  const src = source === 'camera' || source === 'gallery' ? source : 'document';
  if (src === 'camera') {
    return { accept: CAPTURE_ACCEPT.camera, capture: facing === 'user' ? 'user' : 'environment' };
  }
  if (src === 'gallery') {
    return { accept: CAPTURE_ACCEPT.gallery, capture: null };
  }
  return { accept: CAPTURE_ACCEPT.document, capture: null };
}

/**
 * Öffnet den nativen Picker für die gewünschte Quelle ('camera' | 'gallery' | 'document').
 * WICHTIG: Muss synchron innerhalb eines User-Click-Events aufgerufen werden,
 * damit Safari/Chrome auf Mobile den File-Picker nicht blockieren.
 */
export function triggerCaptureInput(source, {
  facing = 'environment',
  allowPdf = true,
  maxBytes = DEFAULT_MAX_BYTES,
  onFile,
  onError,
  onCancel
} = {}) {
  const attrs = buildInputAttrs(source, { facing });
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = attrs.accept;
  if (attrs.capture) input.setAttribute('capture', attrs.capture);
  input.className = 'hidden';
  input.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;';

  let settled = false;
  const cleanup = () => {
    setTimeout(() => { try { input.remove(); } catch {} }, 500);
  };

  input.addEventListener('change', async () => {
    if (settled) return;
    settled = true;
    const file = input.files?.[0] || null;
    cleanup();
    if (!file) {
      onCancel?.();
      return;
    }
    const validation = validateCaptureFile(file, { allowPdf, maxBytes });
    if (!validation.ok) {
      onError?.(validation.error, { file, validation, source });
      return;
    }
    const fileHash = await computeFileHash(file);
    onFile?.({
      file,
      source,
      kind: validation.kind,
      mimeType: validation.mimeType,
      size: validation.size,
      fileHash
    });
  }, { once: true });

  input.addEventListener('cancel', () => {
    if (settled) return;
    settled = true;
    cleanup();
    onCancel?.();
  }, { once: true });

  document.body.appendChild(input);
  input.click();
}

/**
 * Öffnet ein kompaktes Stash-Dark-Theme-Auswahlmenü mit allen drei Quellen:
 * Kamera, Galerie / Fotos und Dokument / PDF (plus Drag & Drop).
 * Gibt ein Promise<{ file, source, kind, mimeType, size, fileHash } | null> zurück.
 */
export function openCaptureSourceDialog({
  title = 'Datei oder Foto erfassen',
  subtitle = 'Wähle Kamera, Galerie / Fotos oder ein Dokument (PDF / Scan).',
  allowPdf = true,
  facing = 'environment',
  maxBytes = DEFAULT_MAX_BYTES,
  onError
} = {}) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', title);
    backdrop.className = 'fixed inset-0 z-[120] bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4';

    const pdfHint = allowPdf
      ? 'PDF, Scan oder Bilddatei (z. B. Drive)'
      : 'Bilddatei (JPG, PNG, WebP, HEIC)';

    backdrop.innerHTML = `
      <div class="w-full sm:max-w-md bg-zinc-900 border border-zinc-800 rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden text-zinc-100">
        <div class="flex items-start justify-between gap-3 px-4 py-3.5 border-b border-zinc-800 bg-zinc-950/70">
          <div class="min-w-0">
            <h3 class="text-sm font-semibold text-white truncate">${esc(title)}</h3>
            <p class="text-xs text-zinc-400 mt-0.5">${esc(subtitle)}</p>
          </div>
          <button type="button" data-cap-close aria-label="Schließen" class="min-w-[44px] min-h-[44px] -mr-2 -my-1.5 flex items-center justify-center rounded-xl text-zinc-400 hover:text-white hover:bg-zinc-800 transition">✕</button>
        </div>
        <div id="cap-dropzone" class="p-4 space-y-2.5">
          <button type="button" data-cap-src="camera" class="w-full min-h-[52px] px-4 py-3 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-zinc-700 hover:border-emerald-500/60 flex items-center gap-3 text-left transition">
            <span class="text-xl shrink-0" aria-hidden="true">📷</span>
            <span class="min-w-0 flex-1">
              <span class="block text-sm font-medium text-white">Kamera</span>
              <span class="block text-xs text-zinc-400">Direkt ein Foto aufnehmen</span>
            </span>
          </button>
          <button type="button" data-cap-src="gallery" class="w-full min-h-[52px] px-4 py-3 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-zinc-700 hover:border-emerald-500/60 flex items-center gap-3 text-left transition">
            <span class="text-xl shrink-0" aria-hidden="true">🖼</span>
            <span class="min-w-0 flex-1">
              <span class="block text-sm font-medium text-white">Galerie / Fotos</span>
              <span class="block text-xs text-zinc-400">Bild aus der Fotomediathek wählen</span>
            </span>
          </button>
          <button type="button" data-cap-src="document" class="w-full min-h-[52px] px-4 py-3 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/35 hover:border-emerald-400/60 flex items-center gap-3 text-left transition">
            <span class="text-xl shrink-0" aria-hidden="true">📁</span>
            <span class="min-w-0 flex-1">
              <span class="block text-sm font-medium text-emerald-200">Dokument / Datei</span>
              <span class="block text-xs text-emerald-300/75">${esc(pdfHint)}</span>
            </span>
          </button>
          <div data-cap-err class="hidden px-3 py-2 rounded-lg bg-red-950/50 border border-red-500/40 text-red-200 text-xs"></div>
          <p class="text-[11px] text-zinc-500 text-center pt-1">Tipp: Auf dem Desktop kannst du eine Datei auch direkt hierher ziehen.</p>
        </div>
      </div>
    `;

    let closed = false;
    const errEl = backdrop.querySelector('[data-cap-err]');
    const showError = (msg) => {
      if (errEl) {
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
      }
      onError?.(msg);
    };

    const buttons = Array.from(backdrop.querySelectorAll('[data-cap-src]'));

    const finish = (result) => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKeyDown);
      backdrop.remove();
      resolve(result);
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const idx = buttons.indexOf(document.activeElement);
        if (idx >= 0 || e.key === 'ArrowDown') {
          e.preventDefault();
          const next = e.key === 'ArrowDown'
            ? (idx + 1) % buttons.length
            : (idx - 1 + buttons.length) % buttons.length;
          buttons[next]?.focus();
        }
      }
    };

    backdrop.querySelector('[data-cap-close]')?.addEventListener('click', () => finish(null));
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) finish(null); });

    buttons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const source = btn.dataset.capSrc;
        // Synchron innerhalb des Click-Handlers öffnen (Mobile User-Gesture erhalten)
        triggerCaptureInput(source, {
          facing,
          allowPdf,
          maxBytes,
          onFile: (payload) => finish(payload),
          onError: (msg) => showError(msg),
          onCancel: () => {}
        });
      });
    });

    const dz = backdrop.querySelector('#cap-dropzone');
    dz?.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('bg-emerald-500/5'); });
    dz?.addEventListener('dragleave', () => dz.classList.remove('bg-emerald-500/5'));
    dz?.addEventListener('drop', async (e) => {
      e.preventDefault();
      dz.classList.remove('bg-emerald-500/5');
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      const validation = validateCaptureFile(file, { allowPdf, maxBytes });
      if (!validation.ok) {
        showError(validation.error);
        return;
      }
      const fileHash = await computeFileHash(file);
      finish({
        file,
        source: 'drop',
        kind: validation.kind,
        mimeType: validation.mimeType,
        size: validation.size,
        fileHash
      });
    });

    document.addEventListener('keydown', onKeyDown);
    document.body.appendChild(backdrop);
    buttons[0]?.focus();
  });
}
