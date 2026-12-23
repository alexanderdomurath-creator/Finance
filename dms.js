// =====================================================================
// dms.js – Shared DMS-Client-Adapter für Stash (BL-07)
// Archiviert Originalbelege (Fotos & PDFs) in Supabase Storage (Bucket 'dms-receipts')
// oder einem konfigurierbaren externen DMS-Endpunkt.
// Im localStorage / fin_documents.dms_ref landen ausschließlich kompakte Metadaten,
// niemals rohe Base64-PDFs oder Bilddaten. Offline-Uploads werden in IndexedDB gepuffert.
// =====================================================================

export const DMS_BUCKET = 'dms-receipts';
const DMS_CONFIG_KEY = 'stash_dms_config_v1';
const DMS_PENDING_KEY = 'stash_dms_pending_v1';
const DMS_QUEUE_DB = 'stash_dms_queue';
const DMS_QUEUE_STORE = 'files';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function formatStorageError(err, { bucket = DMS_BUCKET, path = '', action = 'abrufen' } = {}) {
  const rawMsg = String(err?.message || err?.error || err || '').trim();
  const status = Number(err?.statusCode || err?.status || 0);
  const pathHint = path ? ` (Pfad: ${path})` : '';
  if (status === 401 || /jwt|expired|not authenticated|unauthorized|invalid claim/i.test(rawMsg)) {
    return `Zugriff verweigert (HTTP 401): Sitzung abgelaufen oder nicht angemeldet. Bitte neu anmelden${pathHint}.`;
  }
  if (status === 403 || /row-level security|rls|permission|forbidden|access denied|policy/i.test(rawMsg)) {
    return `Zugriff durch RLS/Storage-Policy blockiert (HTTP 403) in Bucket „${bucket}“${pathHint}. Prüfe, ob der Pfad mit <user_id>/ beginnt und SELECT/INSERT/UPDATE-Policies aktiv sind.`;
  }
  if (status === 404 || /not\s*found|object not found|no such/i.test(rawMsg)) {
    return `Originalbeleg wurde in Bucket „${bucket}“ nicht gefunden (HTTP 404)${pathHint}. Datei fehlt evtl. oder wurde noch nicht hochgeladen.`;
  }
  if (status === 400 || /bad request|invalid bucket|bucket not found/i.test(rawMsg)) {
    return `Storage-Anfrage ungültig (HTTP 400) beim ${action} in Bucket „${bucket}“${pathHint}${rawMsg ? `: ${rawMsg}` : ''}.`;
  }
  return rawMsg || `DMS-${action} fehlgeschlagen (Bucket „${bucket}“${pathHint}).`;
}

export async function computeFileHash(file) {
  if (!file || typeof file.arrayBuffer !== 'function') return '';
  try {
    const cryptoApi = globalThis.crypto?.subtle;
    if (!cryptoApi) return '';
    const buf = await file.arrayBuffer();
    const digest = await cryptoApi.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

export function extForMime(mimeType, fileName = '') {
  const m = String(mimeType || '').toLowerCase();
  if (m === 'application/pdf') return 'pdf';
  if (m === 'image/png') return 'png';
  if (m === 'image/webp') return 'webp';
  if (m === 'image/heic' || m === 'image/heif') return 'heic';
  if (m === 'image/jpeg' || m === 'image/jpg') return 'jpg';
  const match = String(fileName || '').toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  return match ? match[1] : 'bin';
}

export function buildStoragePath({ uid, docKey, dateStr = '', mimeType = '', fileName = '' }) {
  const safeUid = String(uid || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeUid) throw new Error('Kein authentifizierter Nutzer für DMS-Pfad.');
  const dt = String(dateStr || '').match(/^(\d{4})-(\d{2})/);
  const now = new Date();
  const yyyy = dt ? dt[1] : String(now.getFullYear());
  const mm = dt ? dt[2] : String(now.getMonth() + 1).padStart(2, '0');
  const safeKey = String(docKey || ('dms_' + Date.now())).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  const ext = extForMime(mimeType, fileName);
  return `${safeUid}/${yyyy}/${mm}/${safeKey}.${ext}`;
}

export function normalizeDmsRef(ref) {
  if (!ref || typeof ref !== 'object') return null;
  const provider = ref.provider === 'custom' ? 'custom' : 'supabase';
  const path = ref.path ? String(ref.path).trim() : '';
  const url = ref.url ? String(ref.url).trim() : '';
  const docId = String(ref.docId || path || url || '').trim();
  if (!docId || (!path && !url)) return null;
  const fileHash = ref.fileHash ? String(ref.fileHash).trim().toLowerCase() : '';
  return {
    docId,
    provider,
    bucket: provider === 'supabase' ? String(ref.bucket || getDmsBucket()) : '',
    ...(path ? { path } : {}),
    ...(url ? { url } : {}),
    ...(fileHash ? { fileHash } : {}),
    fileName: String(ref.fileName || (docId + '.' + extForMime(ref.mimeType, ref.fileName))).slice(0, 180),
    mimeType: String(ref.mimeType || 'application/octet-stream'),
    size: Math.max(0, Math.round(Number(ref.size) || 0)),
    uploadedAt: String(ref.uploadedAt || new Date().toISOString())
  };
}

export function isValidDmsRef(ref) {
  return Boolean(normalizeDmsRef(ref));
}

export function getDmsConfig() {
  const defaults = { provider: 'supabase', bucket: DMS_BUCKET, publicBucket: false, endpoint: '', token: '' };
  try {
    if (typeof localStorage === 'undefined') return defaults;
    const raw = JSON.parse(localStorage.getItem(DMS_CONFIG_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return defaults;
    return {
      provider: raw.provider === 'custom' ? 'custom' : 'supabase',
      bucket: String(raw.bucket || DMS_BUCKET).trim() || DMS_BUCKET,
      publicBucket: raw.publicBucket === true,
      endpoint: String(raw.endpoint || '').trim(),
      token: String(raw.token || '').trim()
    };
  } catch {
    return defaults;
  }
}

export function getDmsBucket() {
  return getDmsConfig().bucket || DMS_BUCKET;
}

export function setDmsConfig(patch) {
  if (typeof localStorage === 'undefined') return;
  const next = { ...getDmsConfig(), ...(patch || {}) };
  localStorage.setItem(DMS_CONFIG_KEY, JSON.stringify(next));
}

export function isOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

export async function uploadDmsFile(sb, file, { docId = '', dateStr = '', fileHash = '' } = {}) {
  if (!file) throw new Error('Keine Datei ausgewählt.');
  if (!isOnline()) throw new Error('Offline – DMS-Upload nicht möglich.');
  const cfg = getDmsConfig();
  const safeMime = String(file.type || 'application/octet-stream');
  const safeName = String(file.name || `beleg.${extForMime(safeMime)}`);
  const hash = fileHash || (await computeFileHash(file));
  const dmsDocId = docId
    ? `stash_${docId}`
    : (hash ? `stash_h_${hash.slice(0, 20)}` : `stash_${Date.now()}_${Math.floor(Math.random() * 1000)}`);

  if (cfg.provider === 'custom') {
    if (!cfg.endpoint) throw new Error('Kein externer DMS-Endpunkt konfiguriert.');
    const targetUrl = cfg.endpoint.replace(/\/$/, '') + '/' + encodeURIComponent(safeName);
    const headers = { 'Content-Type': safeMime };
    if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
    const res = await fetch(targetUrl, { method: 'PUT', headers, body: file });
    if (!res.ok) throw new Error(`DMS-Upload fehlgeschlagen (HTTP ${res.status})`);
    let remoteUrl = targetUrl;
    let remoteId = dmsDocId;
    try {
      const j = await res.json();
      if (j?.url) remoteUrl = String(j.url);
      if (j?.docId) remoteId = String(j.docId);
    } catch {}
    return normalizeDmsRef({
      docId: remoteId,
      provider: 'custom',
      url: remoteUrl,
      ...(hash ? { fileHash: hash } : {}),
      fileName: safeName,
      mimeType: safeMime,
      size: file.size || 0,
      uploadedAt: new Date().toISOString()
    });
  }

  if (!sb) throw new Error('Supabase-Client nicht verfügbar.');
  const { data: sessionData, error: sessionErr } = await sb.auth.getSession();
  if (sessionErr) throw new Error(formatStorageError(sessionErr, { bucket: cfg.bucket || DMS_BUCKET, action: 'Session prüfen' }));
  const uid = sessionData?.session?.user?.id;
  if (!uid) throw new Error('Zugriff verweigert (HTTP 401): Nicht angemeldet.');

  const bucket = cfg.bucket || DMS_BUCKET;
  const path = buildStoragePath({ uid, docKey: dmsDocId, dateStr, mimeType: safeMime, fileName: safeName });
  const { error } = await sb.storage.from(bucket).upload(path, file, {
    contentType: safeMime,
    upsert: true
  });
  if (error) throw new Error(formatStorageError(error, { bucket, path, action: 'Hochladen' }));

  return normalizeDmsRef({
    docId: dmsDocId,
    provider: 'supabase',
    bucket,
    path,
    ...(hash ? { fileHash: hash } : {}),
    fileName: safeName,
    mimeType: safeMime,
    size: file.size || 0,
    uploadedAt: new Date().toISOString()
  });
}

export async function lookupDmsRefInStorage(sb, { invoiceNumber = '', dateStr = '', docId = '', fileHash = '' } = {}) {
  if (!sb || !isOnline()) return null;
  const { data: sessionData } = await sb.auth.getSession().catch(() => ({ data: null }));
  const uid = sessionData?.session?.user?.id;
  if (!uid) return null;
  const dt = String(dateStr || '').match(/^(\d{4})-(\d{2})/);
  if (!dt) return null;
  const bucket = getDmsBucket();
  const folder = `${uid}/${dt[1]}/${dt[2]}`;
  const { data: files, error } = await sb.storage.from(bucket).list(folder, { limit: 200 });
  if (error || !Array.isArray(files) || !files.length) return null;

  const needles = [
    docId ? `stash_${docId}`.toLowerCase() : '',
    fileHash ? `stash_h_${fileHash.slice(0, 20)}`.toLowerCase() : '',
    invoiceNumber ? String(invoiceNumber).replace(/[^a-zA-Z0-9]/g, '').toLowerCase() : ''
  ].filter((n) => n && n.length >= 4);

  if (!needles.length) return null;
  const hit = files.find((f) => {
    const low = String(f?.name || '').toLowerCase();
    return needles.some((n) => low.includes(n));
  });
  if (!hit?.name) return null;
  const fullPath = `${folder}/${hit.name}`;
  const mimeType = hit.metadata?.mimetype || (/\.pdf$/i.test(hit.name) ? 'application/pdf' : 'image/jpeg');
  return normalizeDmsRef({
    docId: hit.name.replace(/\.[^.]+$/, ''),
    provider: 'supabase',
    bucket,
    path: fullPath,
    ...(fileHash ? { fileHash } : {}),
    fileName: hit.name,
    mimeType,
    size: Number(hit.metadata?.size) || 0,
    uploadedAt: hit.updated_at || hit.created_at || new Date().toISOString()
  });
}

export async function fetchDmsBlobUrl(sb, dmsRef) {
  const ref = normalizeDmsRef(dmsRef);
  if (!ref) throw new Error('Ungültige DMS-Dokumentreferenz.');
  if (!isOnline()) throw new Error('Offline – Originalbeleg kann nicht abgerufen werden.');

  let blob;
  let signedUrl = '';
  if (ref.provider === 'custom' && ref.url) {
    const cfg = getDmsConfig();
    const headers = {};
    if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
    const res = await fetch(ref.url, { headers });
    if (res.status === 404) throw new Error('Originalbeleg wurde im externen DMS nicht gefunden (evtl. gelöscht).');
    if (!res.ok) throw new Error(`Abruf fehlgeschlagen (HTTP ${res.status})`);
    blob = await res.blob();
  } else {
    if (!sb) throw new Error('Supabase-Client nicht verfügbar.');
    const cfg = getDmsConfig();
    const bucket = ref.bucket || cfg.bucket || DMS_BUCKET;
    // Public-Bucket nur bei expliziter Konfiguration; Standard ist Signed URL für Private Buckets
    if (cfg.publicBucket && typeof sb.storage.from(bucket).getPublicUrl === 'function') {
      const pub = sb.storage.from(bucket).getPublicUrl(ref.path);
      if (pub?.data?.publicUrl) {
        const res = await fetch(pub.data.publicUrl);
        if (res.ok) {
          signedUrl = pub.data.publicUrl;
          blob = await res.blob();
        } else {
          throw new Error(formatStorageError({ status: res.status, message: res.statusText }, { bucket, path: ref.path, action: 'Abrufen' }));
        }
      }
    }
    if (!blob) {
      const signed = typeof sb.storage.from(bucket).createSignedUrl === 'function'
        ? await sb.storage.from(bucket).createSignedUrl(ref.path, 120).catch((e) => ({ data: null, error: e }))
        : { data: null, error: null };
      if (signed?.data?.signedUrl) {
        signedUrl = signed.data.signedUrl;
        const res = await fetch(signedUrl);
        if (res.ok) {
          blob = await res.blob();
        } else {
          throw new Error(formatStorageError({ status: res.status, message: res.statusText }, { bucket, path: ref.path, action: 'Abrufen' }));
        }
      } else {
        const { data, error } = await sb.storage.from(bucket).download(ref.path);
        if (error) {
          throw new Error(formatStorageError(error || signed?.error, { bucket, path: ref.path, action: 'Abrufen' }));
        }
        blob = data;
      }
    }
  }

  const blobUrl = URL.createObjectURL(blob);
  return {
    blobUrl,
    signedUrl,
    mimeType: ref.mimeType || blob.type || 'application/octet-stream',
    fileName: ref.fileName || 'Originalbeleg',
    revoke: () => { try { URL.revokeObjectURL(blobUrl); } catch {} }
  };
}

let activeRevoke = null;
let viewerState = {
  kind: 'none',       // 'none' | 'image' | 'pdf'
  mode: 'fit',        // 'fit' | 'width' | 'custom'
  scale: 1,
  expanded: false,
  baseBlobUrl: '',
  baseSignedUrl: '',
  fileName: '',
  imgNaturalW: 0
};
let viewerDragCleanup = null;

function formatFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

function isFullscreenActive(dialog) {
  return Boolean(document.fullscreenElement && document.fullscreenElement === dialog);
}

function isExpandedVisual(dialog) {
  return Boolean(viewerState.expanded || isFullscreenActive(dialog));
}

function syncFullscreenButton(dialog) {
  const btn = dialog.querySelector('#stash-dms-fullscreen');
  if (!btn) return;
  const active = isExpandedVisual(dialog);
  btn.classList.toggle('is-active', active);
  btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  btn.title = active ? 'Vollbild beenden (Esc)' : 'Vollbild öffnen';
  btn.textContent = active ? '⤡ Zurück' : '⤢ Vollbild';
}

async function exitExpandedMode(dialog) {
  viewerState.expanded = false;
  dialog.classList.remove('is-expanded');
  if (isFullscreenActive(dialog) && typeof document.exitFullscreen === 'function') {
    try { await document.exitFullscreen(); } catch {}
  }
  syncFullscreenButton(dialog);
}

async function toggleExpandedMode(dialog) {
  if (isExpandedVisual(dialog)) {
    await exitExpandedMode(dialog);
    return;
  }
  viewerState.expanded = true;
  dialog.classList.add('is-expanded');
  if (typeof dialog.requestFullscreen === 'function') {
    try { await dialog.requestFullscreen(); } catch {
      // Fallback: CSS-Vollbild über .is-expanded bleibt aktiv
    }
  }
  syncFullscreenButton(dialog);
}

function updateToolbarState(dialog) {
  const toolbar = dialog.querySelector('#stash-dms-toolbar');
  const pctEl = dialog.querySelector('#stash-dms-zoom-pct');
  const btnOut = dialog.querySelector('#stash-dms-zoom-out');
  const btnIn = dialog.querySelector('#stash-dms-zoom-in');
  const btnReset = dialog.querySelector('#stash-dms-zoom-reset');
  const btnFit = dialog.querySelector('#stash-dms-fit-width');
  const hintEl = dialog.querySelector('#stash-dms-hint');

  const hasContent = viewerState.kind === 'image' || viewerState.kind === 'pdf';
  if (toolbar) toolbar.classList.toggle('hidden', !hasContent);
  if (!hasContent) return;

  if (btnOut) btnOut.disabled = viewerState.scale <= 0.5 && viewerState.mode === 'custom';
  if (btnIn) btnIn.disabled = viewerState.scale >= 4;
  if (btnFit) {
    const active = viewerState.mode === 'width';
    btnFit.classList.toggle('is-active', active);
    btnFit.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  if (btnReset) {
    const isDefault = viewerState.mode === 'custom' && Math.abs(viewerState.scale - 1) < 0.01;
    btnReset.classList.toggle('is-active', isDefault);
  }
  if (pctEl) {
    if (viewerState.mode === 'fit') pctEl.textContent = 'Fit';
    else if (viewerState.mode === 'width') pctEl.textContent = 'Breite';
    else pctEl.textContent = `${Math.round(viewerState.scale * 100)}%`;
  }
  if (hintEl) {
    if (viewerState.kind === 'pdf') {
      hintEl.classList.add('dms-pdf-hint');
      hintEl.textContent = 'PDF-Zoom via Browser-Viewer oder Steuerung';
    } else {
      hintEl.classList.remove('dms-pdf-hint');
      hintEl.textContent = 'Strg/Cmd + Rad oder Doppelklick · 0 = Reset';
    }
  }
  syncFullscreenButton(dialog);
}

function applyViewerTransform(dialog) {
  const bodyEl = dialog.querySelector('#stash-dms-body');
  if (!bodyEl) return;

  if (viewerState.kind === 'image') {
    const stage = bodyEl.querySelector('#stash-dms-img-stage');
    const img = bodyEl.querySelector('#stash-dms-img');
    if (!stage || !img) return;
    stage.classList.toggle('is-fit', viewerState.mode === 'fit');
    stage.classList.toggle('is-fit-width', viewerState.mode === 'width');
    const isZoomed = viewerState.mode === 'custom' && viewerState.scale > 1.01;
    stage.classList.toggle('is-zoomed', isZoomed);

    if (viewerState.mode === 'fit' || viewerState.mode === 'width') {
      img.style.width = '';
      img.style.maxWidth = '';
      img.style.maxHeight = '';
      img.style.height = '';
    } else {
      const baseW = viewerState.imgNaturalW || img.naturalWidth || stage.clientWidth || 800;
      const targetW = Math.round(Math.max(240, baseW * viewerState.scale));
      img.style.width = `${targetW}px`;
      img.style.maxWidth = 'none';
      img.style.maxHeight = 'none';
      img.style.height = 'auto';
    }
  } else if (viewerState.kind === 'pdf') {
    const frame = bodyEl.querySelector('#stash-dms-pdf-frame');
    if (!frame) return;
    if (viewerState.mode === 'fit' || viewerState.mode === 'width') {
      frame.style.width = '100%';
      frame.style.height = '100%';
      frame.style.minHeight = '60vh';
    } else {
      const pct = Math.round(Math.max(50, Math.min(400, viewerState.scale * 100)));
      frame.style.width = `${pct}%`;
      frame.style.height = `${Math.max(100, pct)}%`;
      frame.style.minHeight = `${Math.round(60 * Math.max(1, viewerState.scale))}vh`;
    }
  }
  updateToolbarState(dialog);
}

function setViewerScale(dialog, nextScale) {
  const clamped = Math.min(4, Math.max(0.5, Math.round(nextScale * 100) / 100));
  viewerState.mode = 'custom';
  viewerState.scale = clamped;
  applyViewerTransform(dialog);
}

function setViewerMode(dialog, mode) {
  viewerState.mode = mode;
  viewerState.scale = 1;
  applyViewerTransform(dialog);
}

function buildPdfSrc(blobUrl, mode) {
  if (mode === 'width') return `${blobUrl}#view=FitH`;
  return `${blobUrl}#view=Fit`;
}

function renderViewerFooter(dialog, { openTarget = '', downloadUrl = '', fileName = 'Originalbeleg' } = {}) {
  const footerEl = dialog.querySelector('#stash-dms-footer');
  if (!footerEl) return;
  if (!openTarget && !downloadUrl) {
    footerEl.classList.add('hidden');
    footerEl.innerHTML = '';
    return;
  }
  const parts = [];
  if (openTarget) {
    parts.push(`<a href="${esc(openTarget)}" target="_blank" rel="noopener" class="dms-footer-btn dms-footer-btn-secondary">In neuem Tab öffnen ↗</a>`);
  }
  if (downloadUrl) {
    parts.push(`<a href="${esc(downloadUrl)}" download="${esc(fileName)}" class="dms-footer-btn dms-footer-btn-primary">Herunterladen</a>`);
  }
  footerEl.innerHTML = parts.join('');
  footerEl.classList.remove('hidden');
}

function resetViewerState(dialog) {
  if (viewerDragCleanup) {
    viewerDragCleanup();
    viewerDragCleanup = null;
  }
  if (activeRevoke) {
    activeRevoke();
    activeRevoke = null;
  }
  viewerState = {
    kind: 'none',
    mode: 'fit',
    scale: 1,
    expanded: false,
    baseBlobUrl: '',
    baseSignedUrl: '',
    fileName: '',
    imgNaturalW: 0
  };
  dialog.classList.remove('is-expanded');
  if (isFullscreenActive(dialog) && typeof document.exitFullscreen === 'function') {
    document.exitFullscreen().catch(() => {});
  }
  const bodyEl = dialog.querySelector('#stash-dms-body');
  if (bodyEl) bodyEl.innerHTML = '';
  renderViewerFooter(dialog, {});
  updateToolbarState(dialog);
}

function attachImageInteractions(dialog, bodyEl) {
  const stage = bodyEl.querySelector('#stash-dms-img-stage');
  const img = bodyEl.querySelector('#stash-dms-img');
  if (!stage || !img) return;

  const onImgLoad = () => {
    viewerState.imgNaturalW = img.naturalWidth || 0;
    applyViewerTransform(dialog);
  };
  img.addEventListener('load', onImgLoad);
  if (img.complete && img.naturalWidth) onImgLoad();

  let dragging = false;
  let startX = 0;
  let startY = 0;
  let scrollL = 0;
  let scrollT = 0;

  const onPointerDown = (e) => {
    if (e.button !== 0) return;
    if (stage.scrollWidth <= stage.clientWidth && stage.scrollHeight <= stage.clientHeight) return;
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    scrollL = stage.scrollLeft;
    scrollT = stage.scrollTop;
    stage.classList.add('is-dragging');
    stage.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e) => {
    if (!dragging) return;
    stage.scrollLeft = scrollL - (e.clientX - startX);
    stage.scrollTop = scrollT - (e.clientY - startY);
  };
  const stopDrag = () => {
    if (!dragging) return;
    dragging = false;
    stage.classList.remove('is-dragging');
  };
  const onDblClick = () => {
    if (viewerState.mode === 'custom' && viewerState.scale > 1.05) {
      setViewerMode(dialog, 'fit');
    } else if (viewerState.mode === 'width') {
      setViewerScale(dialog, 2);
    } else {
      setViewerMode(dialog, 'width');
    }
  };

  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', stopDrag);
  stage.addEventListener('pointercancel', stopDrag);
  stage.addEventListener('dblclick', onDblClick);

  viewerDragCleanup = () => {
    img.removeEventListener('load', onImgLoad);
    stage.removeEventListener('pointerdown', onPointerDown);
    stage.removeEventListener('pointermove', onPointerMove);
    stage.removeEventListener('pointerup', stopDrag);
    stage.removeEventListener('pointercancel', stopDrag);
    stage.removeEventListener('dblclick', onDblClick);
  };
}

function ensurePreviewModal() {
  let dialog = document.getElementById('stash-dms-preview-modal');
  if (dialog && dialog.tagName === 'DIALOG') return dialog;
  if (dialog) dialog.remove();

  dialog = document.createElement('dialog');
  dialog.id = 'stash-dms-preview-modal';
  dialog.className = 'dms-preview-dialog';
  dialog.setAttribute('aria-labelledby', 'stash-dms-title');
  dialog.innerHTML = `
    <div class="dms-dialog-header">
      <div class="min-w-0 flex-1">
        <h3 id="stash-dms-title" class="text-sm font-semibold text-white truncate">Originalbeleg</h3>
        <p id="stash-dms-meta" class="text-[11px] text-zinc-400 truncate"></p>
      </div>
      <button type="button" id="stash-dms-close" class="dms-tool-btn text-base" title="Schließen (Esc)" aria-label="Schließen">✕</button>
    </div>
    <div id="stash-dms-toolbar" class="dms-dialog-toolbar hidden" role="toolbar" aria-label="Beleg-Steuerung">
      <span id="stash-dms-hint" class="text-[11px] text-zinc-400 truncate"></span>
      <div class="flex flex-wrap items-center gap-1.5">
        <div class="dms-toolbar-group">
          <button type="button" id="stash-dms-zoom-out" class="dms-tool-btn font-semibold" title="Verkleinern (−)" aria-label="Verkleinern">−</button>
          <span id="stash-dms-zoom-pct" class="dms-zoom-readout" aria-live="polite">Fit</span>
          <button type="button" id="stash-dms-zoom-in" class="dms-tool-btn font-semibold" title="Vergrößern (+)" aria-label="Vergrößern">+</button>
          <button type="button" id="stash-dms-zoom-reset" class="dms-tool-btn" title="100% (Taste 0)" aria-label="Auf 100% zurücksetzen">100%</button>
        </div>
        <div class="dms-toolbar-group">
          <button type="button" id="stash-dms-fit-width" class="dms-tool-btn" aria-pressed="false" title="An Breite anpassen">Breite</button>
          <button type="button" id="stash-dms-fullscreen" class="dms-tool-btn" aria-pressed="false" title="Vollbild öffnen">⤢ Vollbild</button>
        </div>
      </div>
    </div>
    <div id="stash-dms-body" class="dms-dialog-body"></div>
    <div id="stash-dms-footer" class="dms-dialog-footer hidden"></div>
  `;
  document.body.appendChild(dialog);

  dialog.querySelector('#stash-dms-close')?.addEventListener('click', () => {
    if (dialog.open) dialog.close();
  });

  // Backdrop-Klick per Koordinaten-/Bounding-Box-Prüfung auf das <dialog>-Panel
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog || !dialog.open) return;
    const rect = dialog.getBoundingClientRect();
    const inside = (
      e.clientX >= rect.left && e.clientX <= rect.right &&
      e.clientY >= rect.top && e.clientY <= rect.bottom
    );
    if (!inside) dialog.close();
  });

  // Natives Escape / cancel abfangen: erst Vollbild beenden, sonst schließen
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    if (isExpandedVisual(dialog)) {
      exitExpandedMode(dialog);
      return;
    }
    if (dialog.open) dialog.close();
  });

  // Zuverlässiges Aufräumen beim Schließen
  dialog.addEventListener('close', () => {
    resetViewerState(dialog);
  });

  // Browser-gesteuertes Verlassen des Vollbildmodus synchronisieren
  document.addEventListener('fullscreenchange', () => {
    if (!isFullscreenActive(dialog) && viewerState.expanded) {
      viewerState.expanded = false;
      dialog.classList.remove('is-expanded');
    }
    syncFullscreenButton(dialog);
  });

  // Toolbar-Steuerung
  dialog.querySelector('#stash-dms-zoom-out')?.addEventListener('click', () => {
    const base = viewerState.mode === 'custom' ? viewerState.scale : 1;
    setViewerScale(dialog, base - 0.25);
  });
  dialog.querySelector('#stash-dms-zoom-in')?.addEventListener('click', () => {
    const base = viewerState.mode === 'custom' ? viewerState.scale : 1;
    setViewerScale(dialog, base + 0.25);
  });
  dialog.querySelector('#stash-dms-zoom-reset')?.addEventListener('click', () => {
    setViewerScale(dialog, 1);
  });
  dialog.querySelector('#stash-dms-fit-width')?.addEventListener('click', () => {
    if (viewerState.kind === 'pdf' && viewerState.baseBlobUrl) {
      const nextMode = viewerState.mode === 'width' ? 'fit' : 'width';
      const frame = dialog.querySelector('#stash-dms-pdf-frame');
      if (frame) frame.src = buildPdfSrc(viewerState.baseBlobUrl, nextMode);
      setViewerMode(dialog, nextMode);
    } else {
      setViewerMode(dialog, viewerState.mode === 'width' ? 'fit' : 'width');
    }
  });
  dialog.querySelector('#stash-dms-fullscreen')?.addEventListener('click', () => {
    toggleExpandedMode(dialog);
  });

  // Strg/Cmd + Mausrad zum Zoomen im Dialog
  dialog.addEventListener('wheel', (e) => {
    if (!dialog.open || !(e.ctrlKey || e.metaKey)) return;
    if (viewerState.kind !== 'image' && viewerState.kind !== 'pdf') return;
    e.preventDefault();
    const base = viewerState.mode === 'custom' ? viewerState.scale : 1;
    const delta = e.deltaY < 0 ? 0.2 : -0.2;
    setViewerScale(dialog, base + delta);
  }, { passive: false });

  // Optionale Tastatursteuerung innerhalb des Dialogs
  dialog.addEventListener('keydown', (e) => {
    if (!dialog.open || e.altKey) return;
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.key === '0' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      setViewerScale(dialog, 1);
    } else if ((e.key === '+' || e.key === '=') && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      const base = viewerState.mode === 'custom' ? viewerState.scale : 1;
      setViewerScale(dialog, base + 0.25);
    } else if (e.key === '-' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      const base = viewerState.mode === 'custom' ? viewerState.scale : 1;
      setViewerScale(dialog, base - 0.25);
    }
  });

  return dialog;
}

export async function openDmsPreviewModal(dmsRef, { sb, title = '' } = {}) {
  const ref = normalizeDmsRef(dmsRef);
  if (!ref) return;
  const dialog = ensurePreviewModal();
  const titleEl = dialog.querySelector('#stash-dms-title');
  const metaEl = dialog.querySelector('#stash-dms-meta');
  const bodyEl = dialog.querySelector('#stash-dms-body');

  resetViewerState(dialog);
  titleEl.textContent = title || ref.fileName || 'Originalbeleg';
  const sizeLabel = formatFileSize(ref.size);
  metaEl.textContent = `${ref.fileName}${sizeLabel ? ` · ${sizeLabel}` : ''}`;
  bodyEl.innerHTML = '<div class="py-12 px-4 text-center text-xs text-zinc-400">Originalbeleg wird aus dem DMS geladen…</div>';

  if (!dialog.open) {
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  try {
    const loaded = await fetchDmsBlobUrl(sb, ref);
    if (!dialog.open) {
      loaded.revoke();
      return;
    }
    activeRevoke = loaded.revoke;
    viewerState.baseBlobUrl = loaded.blobUrl;
    viewerState.baseSignedUrl = loaded.signedUrl || '';
    viewerState.fileName = loaded.fileName || ref.fileName || 'Originalbeleg';
    viewerState.mode = 'fit';
    viewerState.scale = 1;

    const isPdf = loaded.mimeType === 'application/pdf' || /\.pdf$/i.test(loaded.fileName);
    if (isPdf) {
      viewerState.kind = 'pdf';
      bodyEl.innerHTML = `
        <div class="dms-pdf-stage">
          <iframe id="stash-dms-pdf-frame" src="${esc(buildPdfSrc(loaded.blobUrl, 'fit'))}" class="dms-pdf-frame" title="${esc(loaded.fileName)}"></iframe>
        </div>
      `;
    } else {
      viewerState.kind = 'image';
      bodyEl.innerHTML = `
        <div id="stash-dms-img-stage" class="dms-img-stage is-fit">
          <img id="stash-dms-img" src="${esc(loaded.blobUrl)}" alt="${esc(loaded.fileName)}" draggable="false" />
        </div>
      `;
      attachImageInteractions(dialog, bodyEl);
    }

    const openTarget = loaded.signedUrl || loaded.blobUrl;
    renderViewerFooter(dialog, { openTarget, downloadUrl: loaded.blobUrl, fileName: loaded.fileName });
    applyViewerTransform(dialog);
  } catch (e) {
    viewerState.kind = 'none';
    updateToolbarState(dialog);
    const fallbackUrl = ref.url || '';
    bodyEl.innerHTML = `
      <div class="p-4">
        <div class="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3.5 text-xs text-rose-300 space-y-1.5">
          <div class="font-semibold">Vorschau konnte nicht geladen werden</div>
          <div class="text-rose-300/90">${esc(e.message || 'Beleg konnte nicht geladen werden.')}</div>
        </div>
      </div>
    `;
    if (fallbackUrl) {
      renderViewerFooter(dialog, { openTarget: fallbackUrl, downloadUrl: fallbackUrl, fileName: ref.fileName || 'Originalbeleg' });
    }
  }
}

// ---------- Offline-Queue (IndexedDB + localStorage Metadaten) ----------

function openQueueDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB nicht verfügbar'));
    const req = indexedDB.open(DMS_QUEUE_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DMS_QUEUE_STORE)) db.createObjectStore(DMS_QUEUE_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB Fehler'));
  });
}

async function idbPut(record) {
  const db = await openQueueDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DMS_QUEUE_STORE, 'readwrite');
    tx.objectStore(DMS_QUEUE_STORE).put(record);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

async function idbGet(id) {
  const db = await openQueueDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DMS_QUEUE_STORE, 'readonly');
    const req = tx.objectStore(DMS_QUEUE_STORE).get(id);
    req.onsuccess = () => { db.close(); resolve(req.result || null); };
    req.onerror = () => { db.close(); reject(req.error); };
  });
}

async function idbDelete(id) {
  const db = await openQueueDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DMS_QUEUE_STORE, 'readwrite');
    tx.objectStore(DMS_QUEUE_STORE).delete(id);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export function getPendingDmsQueue() {
  try {
    if (typeof localStorage === 'undefined') return [];
    const arr = JSON.parse(localStorage.getItem(DMS_PENDING_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter(x => x && x.id) : [];
  } catch {
    return [];
  }
}

function savePendingDmsQueue(list) {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(DMS_PENDING_KEY, JSON.stringify(list));
}

export function hasPendingDmsForDoc(docId) {
  return Boolean(docId && getPendingDmsQueue().some(q => q.docId === docId));
}

export async function enqueueOfflineDms(docId, file, { dateStr = '', error = '' } = {}) {
  const id = 'sdmsq_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
  const buffer = await file.arrayBuffer();
  await idbPut({ id, buffer, mimeType: file.type || 'application/octet-stream', fileName: file.name || 'beleg' });
  const q = getPendingDmsQueue().filter(x => x.docId !== docId);
  q.push({
    id,
    docId: String(docId || ''),
    dateStr: String(dateStr || ''),
    fileName: String(file.name || 'beleg'),
    mimeType: String(file.type || 'application/octet-stream'),
    size: Number(file.size) || 0,
    createdAt: new Date().toISOString(),
    lastError: String(error || '')
  });
  savePendingDmsQueue(q);
  return id;
}

export async function flushDmsQueue(sb, ledger) {
  const q = getPendingDmsQueue();
  if (!q.length || !isOnline()) return { ok: 0, fail: 0, remaining: q.length };
  let ok = 0;
  let fail = 0;
  const remaining = [];
  for (const entry of q) {
    try {
      const rec = await idbGet(entry.id);
      if (!rec || !rec.buffer) continue;
      const blob = new Blob([rec.buffer], { type: entry.mimeType });
      blob.name = entry.fileName;
      const ref = await uploadDmsFile(sb, blob, { docId: entry.docId, dateStr: entry.dateStr });
      if (ledger && typeof ledger.updateDocumentDmsRef === 'function') {
        await ledger.updateDocumentDmsRef(entry.docId, ref);
      }
      await idbDelete(entry.id).catch(() => {});
      ok++;
    } catch (e) {
      fail++;
      remaining.push({ ...entry, lastError: e?.message || String(e) });
    }
  }
  savePendingDmsQueue(remaining);
  return { ok, fail, remaining: remaining.length };
}
