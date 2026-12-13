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
  return {
    docId,
    provider,
    bucket: provider === 'supabase' ? String(ref.bucket || DMS_BUCKET) : '',
    ...(path ? { path } : {}),
    ...(url ? { url } : {}),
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
  try {
    if (typeof localStorage === 'undefined') return { provider: 'supabase', endpoint: '', token: '' };
    const raw = JSON.parse(localStorage.getItem(DMS_CONFIG_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return { provider: 'supabase', endpoint: '', token: '' };
    return {
      provider: raw.provider === 'custom' ? 'custom' : 'supabase',
      endpoint: String(raw.endpoint || '').trim(),
      token: String(raw.token || '').trim()
    };
  } catch {
    return { provider: 'supabase', endpoint: '', token: '' };
  }
}

export function setDmsConfig(patch) {
  if (typeof localStorage === 'undefined') return;
  const next = { ...getDmsConfig(), ...(patch || {}) };
  localStorage.setItem(DMS_CONFIG_KEY, JSON.stringify(next));
}

export function isOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

export async function uploadDmsFile(sb, file, { docId = '', dateStr = '' } = {}) {
  if (!file) throw new Error('Keine Datei ausgewählt.');
  if (!isOnline()) throw new Error('Offline – DMS-Upload nicht möglich.');
  const cfg = getDmsConfig();
  const safeMime = String(file.type || 'application/octet-stream');
  const safeName = String(file.name || `beleg.${extForMime(safeMime)}`);
  const dmsDocId = docId ? `stash_${docId}` : `stash_${Date.now()}_${Math.floor(Math.random() * 1000)}`;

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
      fileName: safeName,
      mimeType: safeMime,
      size: file.size || 0,
      uploadedAt: new Date().toISOString()
    });
  }

  if (!sb) throw new Error('Supabase-Client nicht verfügbar.');
  const { data: sessionData } = await sb.auth.getSession();
  const uid = sessionData?.session?.user?.id;
  if (!uid) throw new Error('Nicht angemeldet.');

  const path = buildStoragePath({ uid, docKey: dmsDocId, dateStr, mimeType: safeMime, fileName: safeName });
  const { error } = await sb.storage.from(DMS_BUCKET).upload(path, file, {
    contentType: safeMime,
    upsert: true
  });
  if (error) throw new Error(error.message || 'DMS-Upload fehlgeschlagen.');

  return normalizeDmsRef({
    docId: dmsDocId,
    provider: 'supabase',
    bucket: DMS_BUCKET,
    path,
    fileName: safeName,
    mimeType: safeMime,
    size: file.size || 0,
    uploadedAt: new Date().toISOString()
  });
}

export async function fetchDmsBlobUrl(sb, dmsRef) {
  const ref = normalizeDmsRef(dmsRef);
  if (!ref) throw new Error('Ungültige DMS-Dokumentreferenz.');
  if (!isOnline()) throw new Error('Offline – Originalbeleg kann nicht abgerufen werden.');

  let blob;
  if (ref.provider === 'custom' && ref.url) {
    const cfg = getDmsConfig();
    const headers = {};
    if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
    const res = await fetch(ref.url, { headers });
    if (!res.ok) throw new Error(`Abruf fehlgeschlagen (HTTP ${res.status})`);
    blob = await res.blob();
  } else {
    if (!sb) throw new Error('Supabase-Client nicht verfügbar.');
    const { data, error } = await sb.storage.from(ref.bucket || DMS_BUCKET).download(ref.path);
    if (error) throw new Error(error.message || 'DMS-Abruf fehlgeschlagen.');
    blob = data;
  }

  const blobUrl = URL.createObjectURL(blob);
  return {
    blobUrl,
    mimeType: ref.mimeType || blob.type || 'application/octet-stream',
    fileName: ref.fileName || 'Originalbeleg',
    revoke: () => { try { URL.revokeObjectURL(blobUrl); } catch {} }
  };
}

let activeRevoke = null;

function ensurePreviewModal() {
  let el = document.getElementById('stash-dms-preview-modal');
  if (el) return el;
  el = document.createElement('div');
  el.id = 'stash-dms-preview-modal';
  el.className = 'hidden fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6';
  el.innerHTML = `
    <div class="bg-zinc-900 border border-zinc-700 rounded-2xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
      <div class="flex items-center justify-between gap-3 px-4 py-3 border-b border-zinc-800">
        <div class="min-w-0">
          <h3 id="stash-dms-title" class="text-sm font-semibold text-white truncate">Originalbeleg</h3>
          <p id="stash-dms-meta" class="text-[11px] text-zinc-400 truncate"></p>
        </div>
        <button type="button" id="stash-dms-close" class="text-zinc-400 hover:text-white px-2 py-1 text-base">✕</button>
      </div>
      <div id="stash-dms-body" class="p-4 flex-1 overflow-auto"></div>
      <div id="stash-dms-footer" class="hidden px-4 py-3 border-t border-zinc-800 flex gap-2"></div>
    </div>
  `;
  document.body.appendChild(el);
  const close = () => {
    if (activeRevoke) { activeRevoke(); activeRevoke = null; }
    el.classList.add('hidden');
  };
  el.querySelector('#stash-dms-close').addEventListener('click', close);
  el.addEventListener('click', e => { if (e.target === el) close(); });
  return el;
}

export async function openDmsPreviewModal(dmsRef, { sb, title = '' } = {}) {
  const ref = normalizeDmsRef(dmsRef);
  if (!ref) return;
  const modal = ensurePreviewModal();
  const titleEl = modal.querySelector('#stash-dms-title');
  const metaEl = modal.querySelector('#stash-dms-meta');
  const bodyEl = modal.querySelector('#stash-dms-body');
  const footerEl = modal.querySelector('#stash-dms-footer');

  if (activeRevoke) { activeRevoke(); activeRevoke = null; }
  titleEl.textContent = title || ref.fileName || 'Originalbeleg';
  metaEl.textContent = `${ref.fileName}${ref.size ? ` · ${Math.max(1, Math.round(ref.size / 1024))} KB` : ''}`;
  bodyEl.innerHTML = '<div class="py-12 text-center text-xs text-zinc-400">Originalbeleg wird aus dem DMS geladen…</div>';
  footerEl.classList.add('hidden');
  footerEl.innerHTML = '';
  modal.classList.remove('hidden');

  try {
    const loaded = await fetchDmsBlobUrl(sb, ref);
    activeRevoke = loaded.revoke;
    const isPdf = loaded.mimeType === 'application/pdf' || /\.pdf$/i.test(loaded.fileName);
    bodyEl.innerHTML = isPdf
      ? `<iframe src="${esc(loaded.blobUrl)}" class="w-full h-[65vh] rounded-xl bg-zinc-950 border border-zinc-800" title="${esc(loaded.fileName)}"></iframe>`
      : `<div class="flex justify-center bg-zinc-950 border border-zinc-800 rounded-xl p-2"><img src="${esc(loaded.blobUrl)}" alt="${esc(loaded.fileName)}" class="max-w-full max-h-[65vh] object-contain rounded-lg" /></div>`;
    footerEl.innerHTML = `
      <a href="${esc(loaded.blobUrl)}" target="_blank" rel="noopener" class="flex-1 text-center py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-sky-300 border border-zinc-700">In neuem Tab öffnen ↗</a>
      <a href="${esc(loaded.blobUrl)}" download="${esc(loaded.fileName)}" class="flex-1 text-center py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-xs font-semibold text-zinc-950">Herunterladen</a>
    `;
    footerEl.classList.remove('hidden');
  } catch (e) {
    bodyEl.innerHTML = `<div class="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 text-xs text-rose-300">${esc(e.message || 'Beleg konnte nicht geladen werden.')}</div>`;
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
