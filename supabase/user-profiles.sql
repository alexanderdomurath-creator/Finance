-- Zentrales Benutzerprofil für Stash (und optional Ember über Supabase-Auth):
-- Speichert Timeline-Sync-Key und KI-API-Konfiguration pro auth.uid().
-- Im Supabase SQL-Editor ausführen. Idempotent. Ohne diese Tabelle nutzt die App weiterhin nur localStorage.

create table if not exists user_profiles (
  user_id           uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  timeline_sync_key text,
  ai_provider       text not null default 'gemini' check (ai_provider in ('gemini', 'openai', 'anthropic')),
  ai_model          text,
  ai_api_key        text,
  avatar_url        text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create or replace function user_profiles_touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists user_profiles_set_updated_at on user_profiles;
create trigger user_profiles_set_updated_at
  before update on user_profiles
  for each row execute function user_profiles_touch_updated_at();

alter table user_profiles enable row level security;
drop policy if exists own_rows on user_profiles;
create policy own_rows on user_profiles for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on user_profiles to authenticated;

notify pgrst, 'reload schema';
