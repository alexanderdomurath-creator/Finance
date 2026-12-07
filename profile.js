// profile.js – Zentrales Benutzerprofil in Supabase (user_profiles) mit localStorage-Cache/Fallback.
import { callWithRetry } from './ledger.js?v=20261207-185';
import { AI_DEFAULTS, getAiConfig, setAiConfig, clearAiConfig } from './aiSuggest.js?v=20261207-185';

let profileState = { loaded: false, available: true, userId: null };

function getLocalSyncKey() {
  return typeof window !== 'undefined' && window.FinTimeline?.getTimelineSyncKey
    ? window.FinTimeline.getTimelineSyncKey()
    : '';
}

function setLocalSyncKey(val) {
  return typeof window !== 'undefined' && window.FinTimeline?.setTimelineSyncKey
    ? window.FinTimeline.setTimelineSyncKey(val)
    : String(val || '').trim();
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
  profileState = { loaded: false, available: true, userId: null };
}

/**
 * Lädt user_profiles beim Login und synchronisiert mit localStorage.
 * Existieren lokal Keys, die in der DB noch fehlen, werden sie einmalig ins Profil migriert.
 */
export async function loadUserProfile(sb, userId) {
  if (!sb || !userId) return { available: false, migrated: false };
  profileState.userId = userId;
  try {
    const { data, error } = await callWithRetry(
      () => sb.from('user_profiles')
        .select('user_id, timeline_sync_key, ai_provider, ai_model, ai_api_key')
        .eq('user_id', userId)
        .maybeSingle(),
      { label: 'user_profiles.load', timeoutMs: 8000, retries: 1 }
    );
    if (error) {
      if (isMissingTableError(error)) {
        profileState = { loaded: true, available: false, userId };
        return { available: false, migrated: false };
      }
      throw error;
    }

    profileState = { loaded: true, available: true, userId };
    const localSync = getLocalSyncKey();
    const localAi = getAiConfig();

    if (data) {
      const patch = {};
      if (data.timeline_sync_key) {
        setLocalSyncKey(data.timeline_sync_key);
      } else if (localSync) {
        patch.timeline_sync_key = localSync;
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
  const clean = setLocalSyncKey(syncKey);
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
