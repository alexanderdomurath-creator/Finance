-- Stichwortregeln für die PayPal-/Amazon-Aufteilung (Stufe 3): Stichwort → Konto.
-- Im Supabase SQL-Editor ausführen. Idempotent. Ohne diese Tabelle arbeitet die App wie bisher (Konto bleibt leer).
-- source 'learned': Wort aus bestätigten Splits, hits zählt Bestätigungen. source 'manual': in der App angelegt (Teilstring, zählt zehnfach).

create table if not exists fin_category_rules (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  keyword     text not null,
  account_id  text not null,
  hits               int     not null default 1 check (hits >= 1),
  source             text    not null default 'learned' check (source in ('manual','learned')),
  manual_cost_object boolean not null default false,
  created_at         timestamptz not null default now(),
  unique (user_id, keyword, account_id)
);

alter table fin_category_rules enable row level security;
drop policy if exists own_rows on fin_category_rules;
create policy own_rows on fin_category_rules for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on fin_category_rules to authenticated;

notify pgrst, 'reload schema';
