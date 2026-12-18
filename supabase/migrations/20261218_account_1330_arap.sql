-- Migration: Konto 1330 (Aktive Rechnungsabgrenzung / ARAP) unter Sammelkonto 1300 anlegen.
-- Im Supabase SQL-Editor ausführen. Idempotent.
--
-- Schema-Hinweis (Stash):
-- - Die Kontenrahmen-Tabelle heißt public.fin_accounts (nicht public.accounts).
-- - Spalten: id (text, PK), user_id (uuid), name (text), account_class (text),
--   parent_id (text, nullable), is_active (boolean).
-- - Es gibt keine Spalten is_summary / normal_balance:
--   * Sammelkonten werden in report.js / accountsView.js dynamisch über parent_id abgeleitet
--     (1300 gilt automatisch als Sammelkonto, da 1310/1320/1330 darauf zeigen).
--   * Die natürliche Saldierungsrichtung folgt aus account_class ('asset' = Soll - Haben).
-- - Da fin_accounts.id Primärschlüssel ist (vgl. FK REFERENCES fin_accounts(id)),
--   wird ON CONFLICT (id) verwendet (bzw. Fallback über user_id-Zuordnung).

begin;

-- 1. RLS auf fin_accounts aktiv lassen & idempotente Owner-Policy sicherstellen
alter table public.fin_accounts enable row level security;

do $$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename  = 'fin_accounts'
      and (policyname = 'own_rows' or policyname = 'fin_accounts_owner_all')
  ) then
    create policy fin_accounts_owner_all
      on public.fin_accounts
      for all
      to authenticated
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;
end $$;

-- 2. Sammelkonto 1300 sicherstellen (falls noch nicht vorhanden)
with target_user as (
  select coalesce(
    auth.uid(),
    (select distinct user_id from public.fin_accounts limit 1),
    (select id from auth.users where (select count(*) from auth.users) = 1 limit 1)
  ) as user_id
)
insert into public.fin_accounts (id, user_id, name, account_class, parent_id, is_active)
select
  '1300',
  u.user_id,
  'Forderungen & Pfandguthaben',
  'asset',
  null,
  true
from target_user u
where u.user_id is not null
on conflict (id) do nothing;

-- 3. Idempotenter Upsert für das neue Aktiv-Unterkonto 1330 (ARAP) unter 1300
with target_user as (
  select coalesce(
    auth.uid(),
    (select distinct user_id from public.fin_accounts limit 1),
    (select id from auth.users where (select count(*) from auth.users) = 1 limit 1)
  ) as user_id
)
insert into public.fin_accounts (id, user_id, name, account_class, parent_id, is_active)
select
  '1330',
  u.user_id,
  'Aktive Rechnungsabgrenzung (ARAP)',
  'asset',
  '1300',
  true
from target_user u
where u.user_id is not null
on conflict (id) do update
set
  name          = excluded.name,
  account_class = excluded.account_class,
  parent_id     = excluded.parent_id,
  is_active     = excluded.is_active;

commit;
