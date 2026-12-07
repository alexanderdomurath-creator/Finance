// profile.js – Zentrales Benutzerprofil in Supabase (user_profiles) mit localStorage-Cache/Fallback.
import { callWithRetry } from './ledger.js?v=20261207-232';
import { AI_DEFAULTS, getAiConfig, setAiConfig, clearAiConfig } from './aiSuggest.js?v=20261207-232';

const AVATAR_STORAGE_PREFIX = 'stash.profileAvatar.v1:';
let profileState = { loaded: false, available: true, hasAvatarColumn: true, userId: null };

function getLocalSyncKey() {
  return typeof window !== 'undefined' && window.FinTimeline?.getTimelineSyncKey
    ? window.FinTimeline.getTimelineSyncKey()
    : '';
}

function avatarStorageKey(syncKey = getLocalSyncKey()) {
  const clean = String(syncKey || '').trim();
  return `${AVATAR_STORAGE_PREFIX}${clean || '_local'}`;
}

export function getProfileAvatar(syncKey = getLocalSyncKey()) {
  try {
    return localStorage.getItem(avatarStorageKey(syncKey)) || '';
  } catch {
    return '';
  }
}

function setLocalAvatar(dataUrl, syncKey = getLocalSyncKey()) {
  const clean = String(dataUrl || '').trim();
  try {
    const key = avatarStorageKey(syncKey);
    if (clean) localStorage.setItem(key, clean);
    else localStorage.removeItem(key);
  } catch {}
  return clean;
}

export function isAvatarSyncAvailable() {
  return profileState.available && profileState.hasAvatarColumn;
}

/**
 * Schneidet ein Bild-File mittig quadratisch zu und skaliert es auf `size`×`size` px (JPEG).
 */
export async function resizeAvatarFile(file, size = 160, quality = 0.82) {
  if (!file) throw new Error('Keine Bilddatei ausgewählt.');
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Bild konnte nicht gelesen werden.'));
    reader.readAsDataURL(file);
  });
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Bildformat wird nicht unterstützt.'));
    el.src = dataUrl;
  });
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const side = Math.max(1, Math.min(w, h));
  const sx = Math.floor((w - side) / 2);
  const sy = Math.floor((h - side) / 2);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
  return canvas.toDataURL('image/jpeg', quality);
}

function setLocalSyncKey(val) {
  return typeof window !== 'undefined' && window.FinTimeline?.setTimelineSyncKey
    ? window.FinTimeline.setTimelineSyncKey(val)
    : String(val || '').trim();
}

function isMissingAvatarColumnError(err) {
  if (!err) return false;
  const msg = String(err.message || '');
  return /avatar_url/i.test(msg) && /does not exist|schema cache|not find|column/i.test(msg);
}

function isMissingTableError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '');
  return code === 'PGRST205' || code === '42P01' || err.status === 404 ||
    (/user_profiles/i.test(msg) && /does not exist|not find|schema cache/i.test(msg));
}

async function resolveUserId(sb) {
  if (profileState.userId) return profileState.userId;
  const { data } = await sb.auth.getSession();
  const uid = data?.session?.user?.id || null;
  if (uid) profileState.userId = uid;
  return uid;
}

export function isProfileSyncAvailable() {
  return profileState.available;
}

export function clearProfileLocalCache() {
  clearAiConfig();
  setLocalSyncKey('');
  profileState = { loaded: false, available: true, hasAvatarColumn: true, userId: null };
}

/**
 * Lädt user_profiles beim Login und synchronisiert mit localStorage.
 * Existieren lokal Keys, die in der DB noch fehlen, werden sie einmalig ins Profil migriert.
 */
export async function loadUserProfile(sb, userId) {
  if (!sb || !userId) return { available: false, migrated: false };
  profileState.userId = userId;
  try {
    let hasAvatarCol = true;
    let res = await callWithRetry(
      () => sb.from('user_profiles')
        .select('user_id, timeline_sync_key, ai_provider, ai_model, ai_api_key, avatar_url')
        .eq('user_id', userId)
        .maybeSingle(),
      { label: 'user_profiles.load', timeoutMs: 8000, retries: 1 }
    );
    if (res.error && isMissingAvatarColumnError(res.error)) {
      hasAvatarCol = false;
      res = await callWithRetry(
        () => sb.from('user_profiles')
          .select('user_id, timeline_sync_key, ai_provider, ai_model, ai_api_key')
          .eq('user_id', userId)
          .maybeSingle(),
        { label: 'user_profiles.load', timeoutMs: 8000, retries: 1 }
      );
    }
    const { data, error } = res;
    if (error) {
      if (isMissingTableError(error)) {
        profileState = { loaded: true, available: false, hasAvatarColumn: false, userId };
        return { available: false, migrated: false };
      }
      throw error;
    }

    profileState = { loaded: true, available: true, hasAvatarColumn: hasAvatarCol, userId };
    const localSync = getLocalSyncKey();
    const localAi = getAiConfig();

    if (data) {
      const patch = {};
      let activeSync = localSync;
      if (data.timeline_sync_key) {
        activeSync = setLocalSyncKey(data.timeline_sync_key);
      } else if (localSync) {
        patch.timeline_sync_key = localSync;
      }

      if (hasAvatarCol) {
        const localAv = getProfileAvatar(activeSync) || getProfileAvatar('');
        if (data.avatar_url) {
          setLocalAvatar(data.avatar_url, activeSync);
        } else if (localAv) {
          patch.avatar_url = localAv;
        }
      }

      if (data.ai_api_key) {
        const prov = data.ai_provider === 'openai' ? 'openai' : 'gemini';
        setAiConfig({
          provider: prov,
          model: data.ai_model || AI_DEFAULTS[prov].model,
          apiKey: data.ai_api_key
        });
      } else if (localAi.apiKey) {
        patch.ai_provider = localAi.provider;
        patch.ai_model = localAi.model;
        patch.ai_api_key = localAi.apiKey;
      }

      if (Object.keys(patch).length > 0) {
        await callWithRetry(
          () => sb.from('user_profiles').upsert({ user_id: userId, ...patch }, { onConflict: 'user_id' }),
          { label: 'user_profiles.migrate', timeoutMs: 8000, retries: 1 }
        );
        return { available: true, migrated: true };
      }
      return { available: true, migrated: false };
    }

    // Noch keine Profilzeile vorhanden: lokale Keys übernehmen, falls gesetzt
    if (localSync || localAi.apiKey) {
      const row = {
        user_id: userId,
        timeline_sync_key: localSync || null,
        ai_provider: localAi.provider,
        ai_model: localAi.model,
        ai_api_key: localAi.apiKey || null
      };
      await callWithRetry(
        () => sb.from('user_profiles').upsert(row, { onConflict: 'user_id' }),
        { label: 'user_profiles.init', timeoutMs: 8000, retries: 1 }
      );
      return { available: true, migrated: true };
    }
    return { available: true, migrated: false };
  } catch (e) {
    console.warn('Profil konnte nicht geladen werden (lokaler Fallback aktiv):', e?.message || e);
    profileState = { loaded: true, available: false, userId };
    return { available: false, migrated: false, error: e };
  }
}

export async function saveTimelineSyncKeyToProfile(sb, syncKey) {
  const prevSync = getLocalSyncKey();
  const prevAvatar = getProfileAvatar(prevSync);
  const clean = setLocalSyncKey(syncKey);
  if (clean && prevAvatar && !getProfileAvatar(clean)) {
    setLocalAvatar(prevAvatar, clean);
  }
  if (!sb || !profileState.available) return { ok: true, synced: false, value: clean };
  const userId = await resolveUserId(sb);
  if (!userId) return { ok: true, synced: false, value: clean };

  const { error } = await callWithRetry(
    () => sb.from('user_profiles').upsert({ user_id: userId, timeline_sync_key: clean || null }, { onConflict: 'user_id' }),
    { label: 'user_profiles.saveSyncKey', timeoutMs: 8000, retries: 1 }
  );
  if (error) {
    if (isMissingTableError(error)) {
      profileState.available = false;
      return { ok: true, synced: false, value: clean };
    }
    throw error;
  }
  return { ok: true, synced: true, value: clean };
}

export async function saveAiConfigToProfile(sb, { provider, model, apiKey }) {
  const cfg = setAiConfig({ provider, model, apiKey });
  if (!sb || !profileState.available) return { ok: true, synced: false, config: cfg };
  const userId = await resolveUserId(sb);
  if (!userId) return { ok: true, synced: false, config: cfg };

  const { error } = await callWithRetry(
    () => sb.from('user_profiles').upsert({
      user_id: userId,
      ai_provider: cfg.provider,
      ai_model: cfg.model,
      ai_api_key: cfg.apiKey || null
    }, { onConflict: 'user_id' }),
    { label: 'user_profiles.saveAiConfig', timeoutMs: 8000, retries: 1 }
  );
  if (error) {
    if (isMissingTableError(error)) {
      profileState.available = false;
      return { ok: true, synced: false, config: cfg };
    }
    throw error;
  }
  return { ok: true, synced: true, config: cfg };
}

export async function saveProfileAvatarToProfile(sb, avatarUrl, syncKey = getLocalSyncKey()) {
  const cleanSync = String(syncKey || '').trim();
  const clean = setLocalAvatar(avatarUrl, cleanSync);
  if (!sb || !profileState.available || !profileState.hasAvatarColumn) {
    return { ok: true, synced: false, avatarUrl: clean, syncKey: cleanSync };
  }
  const userId = await resolveUserId(sb);
  if (!userId) return { ok: true, synced: false, avatarUrl: clean, syncKey: cleanSync };

  const payload = { user_id: userId, avatar_url: clean || null };
  if (cleanSync) payload.timeline_sync_key = cleanSync;

  const { error } = await callWithRetry(
    () => sb.from('user_profiles').upsert(payload, { onConflict: 'user_id' }),
    { label: 'user_profiles.saveAvatar', timeoutMs: 8000, retries: 1 }
  );
  if (error) {
    if (isMissingTableError(error)) {
      profileState.available = false;
      return { ok: true, synced: false, avatarUrl: clean, syncKey: cleanSync };
    }
    if (isMissingAvatarColumnError(error)) {
      profileState.hasAvatarColumn = false;
      return { ok: true, synced: false, avatarUrl: clean, syncKey: cleanSync };
    }
    throw error;
  }
  return { ok: true, synced: true, avatarUrl: clean, syncKey: cleanSync };
}
