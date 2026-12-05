-- CO-Modul (Controlling), Stufe 1: Kontierungsobjekte (Kostenstellen + Innenaufträge).
-- Im Supabase SQL-Editor ausführen. Idempotent. Setzt das Hauptbuch-Schema (fin_document_items) voraus.
-- Die RPC fin_post_document bleibt unverändert: die App setzt cost_object_id nach dem Buchen per UPDATE
-- auf die Positionen (Voraussetzung: kein Update-Sperr-Trigger auf fin_document_items).

create table if not exists fin_cost_objects (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users on delete cascade,
  code           text not null,                       -- z. B. KST-WOHNEN, IO-2027-UMZUG
  name           text not null,
  type           text not null check (type in ('COST_CENTER','INTERNAL_ORDER')),
  status         text not null default 'ACTIVE' check (status in ('PLANNED','ACTIVE','CLOSED')),
  monthly_budget numeric(14,2),                       -- Kostenstelle: Soll pro Monat
  total_budget   numeric(14,2),                       -- Innenauftrag: Gesamtbudget
  valid_from     date,
  valid_to       date,
  created_at     timestamptz not null default now(),
  unique (user_id, code)
);

alter table fin_document_items
  add column if not exists cost_object_id uuid references fin_cost_objects(id) on delete set null,
  add column if not exists accrual_months int not null default 1 check (accrual_months >= 1);

create index if not exists fin_items_cost_object_idx on fin_document_items (cost_object_id) where cost_object_id is not null;

alter table fin_cost_objects enable row level security;
drop policy if exists own_rows on fin_cost_objects;
create policy own_rows on fin_cost_objects for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on fin_cost_objects to authenticated;

-- Standard-Kontierungsobjekt je Händler: der CSV-Import kontiert neue Belege dieses Händlers automatisch.
alter table fin_merchants
  add column if not exists default_cost_object_id uuid references fin_cost_objects(id) on delete set null;

-- Start-Kostenstellen (Lebensbereiche) und ein Beispiel-Innenauftrag; nur anlegen, wenn noch nicht vorhanden.
-- Im SQL-Editor ist auth.uid() leer (läuft als postgres): user_id kommt daher aus auth.users.
-- Nur bei genau einem Nutzer (Ein-Nutzer-App); sonst werden keine Startdaten angelegt (dann in der App unter „Kontierung“ anlegen).
insert into fin_cost_objects (user_id, code, name, type, status)
select u.id, v.code, v.name, v.type, v.status
from (select id from auth.users where (select count(*) from auth.users) = 1) u
cross join (values
  ('KST-WOHNEN',         'Wohnen',                 'COST_CENTER',    'ACTIVE'),
  ('KST-SPORT-FITNESS',  'Sport & Fitness',        'COST_CENTER',    'ACTIVE'),
  ('KST-MOBILITAET',     'Mobilität',              'COST_CENTER',    'ACTIVE'),
  ('KST-FREIZEIT',       'Freizeit',               'COST_CENTER',    'ACTIVE'),
  ('IO-2027-ARGENTINIEN','Argentinien-Reise 2027', 'INTERNAL_ORDER', 'PLANNED')
) as v(code, name, type, status)
on conflict (user_id, code) do nothing;

notify pgrst, 'reload schema';
