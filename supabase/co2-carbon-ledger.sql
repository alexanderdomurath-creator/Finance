-- CO2e-Tracking & SAP-CO-Kontierungsmodell (Phase 1)
-- Im Supabase SQL-Editor ausführen. Idempotent. Setzt supabase/co-cost-objects.sql voraus.
-- Erweitert fin_cost_objects (Single Source of Truth für FI & CO2e) um PROFIT_CENTER und default_sector
-- und legt emission_factors sowie carbon_ledger an.

-- ---------- 1. Stammdaten: emission_factors ----------
create table if not exists emission_factors (
  id             uuid primary key default gen_random_uuid(),
  category       text not null,
  unit           text not null check (unit in ('km','liter','kwh','eur','kg')),
  factor_kg_co2e numeric(12,6) not null,
  valid_from     date not null,
  valid_to       date,
  source_note    text,
  unique (category, unit, valid_from)
);

alter table emission_factors enable row level security;
drop policy if exists read_emission_factors on emission_factors;
create policy read_emission_factors on emission_factors
  for select to authenticated using (true);
grant select on emission_factors to authenticated;

-- ---------- 2. Stammdaten: fin_cost_objects erweitern ----------
alter table fin_cost_objects drop constraint if exists fin_cost_objects_type_check;
alter table fin_cost_objects add constraint fin_cost_objects_type_check
  check (type in ('COST_CENTER','INTERNAL_ORDER','PROFIT_CENTER'));

alter table fin_cost_objects
  add column if not exists default_sector text;
alter table fin_cost_objects drop constraint if exists fin_cost_objects_sector_chk;
alter table fin_cost_objects add constraint fin_cost_objects_sector_chk
  check (default_sector is null or default_sector in ('mobility','housing','nutrition','consumption'));

-- Bestehende Start-Kostenstellen mit Standard-Sektor verknüpfen (nur wenn noch leer)
update fin_cost_objects set default_sector = 'housing'     where code = '1000-WOHNEN'         and default_sector is null;
update fin_cost_objects set default_sector = 'nutrition'   where code = '1100-ALLTAG'         and default_sector is null;
update fin_cost_objects set default_sector = 'mobility'    where code in ('1200-MOBILITAET','5000-REISEN','IO-2027-ARGENTINIEN') and default_sector is null;
update fin_cost_objects set default_sector = 'consumption' where code = '4000-HOBBYS'         and default_sector is null;

-- Profit Center ergänzen (Ein-Nutzer-App über auth.users)
insert into fin_cost_objects (user_id, code, name, type, status, default_sector)
select u.id, v.code, v.name, v.type, v.status, null
from (select id from auth.users where (select count(*) from auth.users) = 1) u
cross join (values
  ('PC_BERUF',   'Beruf & Gehalt',              'PROFIT_CENTER', 'ACTIVE'),
  ('PC_KAPITAL', 'Kapitalerträge & Dividenden', 'PROFIT_CENTER', 'ACTIVE')
) as v(code, name, type, status)
on conflict (user_id, code) do nothing;

-- ---------- 3. Bewegungsdaten: carbon_ledger ----------
create table if not exists carbon_ledger (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null default auth.uid() references auth.users on delete cascade,
  booking_date         date not null,
  sector               text not null check (sector in ('mobility','housing','nutrition','consumption')),
  cost_object_id       uuid not null references fin_cost_objects(id) on delete restrict,
  activity_type        text not null,
  quantity             numeric(14,4) not null,
  unit                 text not null check (unit in ('km','liter','kwh','eur','kg')),
  co2e_kg              numeric(14,4) not null,
  is_offset_or_feedin  boolean not null default false,
  status               text not null default 'verified' check (status in ('estimated','verified')),
  source_system        text not null check (source_system in ('amber_inventory','finance_import','manual_travel','reconciliation')),
  source_ref_id        text,
  category             text,
  fraction             text,
  notes                text,
  created_at           timestamptz not null default now()
);

create index if not exists carbon_ledger_date_idx on carbon_ledger (user_id, booking_date desc);
create index if not exists carbon_ledger_co_idx   on carbon_ledger (cost_object_id);
create index if not exists idx_carbon_ledger_category_fraction on carbon_ledger (category, fraction);
create unique index if not exists carbon_ledger_dedupe_uidx
  on carbon_ledger (user_id, source_system, source_ref_id)
  where source_ref_id is not null;

alter table carbon_ledger enable row level security;
drop policy if exists own_rows on carbon_ledger;
create policy own_rows on carbon_ledger for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on carbon_ledger to authenticated;

-- ---------- 4. Initial-Seeds: emission_factors (UBA / atmosfair Richtwerte) ----------
insert into emission_factors (category, unit, factor_kg_co2e, valid_from, valid_to, source_note)
values
  ('flight_base',            'km',    0.115000, '2024-01-01', null, 'atmosfair Basisfaktor (vor RFI 2,0 & Klassenfaktor)'),
  ('flight_economy',         'km',    0.230000, '2024-01-01', null, 'atmosfair inkl. RFI 2,0 (Economy 1,0)'),
  ('flight_premium_economy', 'km',    0.299000, '2024-01-01', null, 'atmosfair inkl. RFI 2,0 (Premium Economy 1,3)'),
  ('flight_business',        'km',    0.460000, '2024-01-01', null, 'atmosfair inkl. RFI 2,0 (Business 2,0)'),
  ('flight_first',           'km',    0.690000, '2024-01-01', null, 'atmosfair inkl. RFI 2,0 (First 3,0)'),
  ('car_petrol',             'liter', 2.370000, '2024-01-01', null, 'UBA Benzin direkt'),
  ('car_petrol',             'km',    0.166000, '2024-01-01', null, 'UBA Pkw Benzin Ø (~7 l/100 km)'),
  ('car_diesel',             'liter', 2.650000, '2024-01-01', null, 'UBA Diesel direkt'),
  ('car_diesel',             'km',    0.160000, '2024-01-01', null, 'UBA Pkw Diesel Ø (~6 l/100 km)'),
  ('train_ice',              'km',    0.046000, '2024-01-01', null, 'UBA Fernverkehr Bahn'),
  ('train_regional',         'km',    0.058000, '2024-01-01', null, 'UBA Nahverkehr Bahn'),
  ('train_ticket',           'eur',   0.180000, '2024-01-01', null, 'Ausgabenbasierter Richtwert Bahn/ÖPNV'),
  ('heating_gas',            'kwh',   0.201000, '2024-01-01', null, 'UBA Erdgas'),
  ('electricity_mix',        'kwh',   0.380000, '2024-01-01', null, 'UBA deutscher Strommix'),
  ('food_beef',              'kg',   13.600000, '2024-01-01', null, 'UBA Rindfleisch'),
  ('food_dairy',             'kg',    3.500000, '2024-01-01', null, 'UBA Milchprodukte Ø'),
  ('food_veg',               'kg',    0.600000, '2024-01-01', null, 'UBA Gemüse/Obst Ø'),
  ('food_drinks',            'kg',    0.400000, '2024-01-01', null, 'UBA Getränke Ø'),
  ('waste_residual',         'kg',    0.350000, '2024-01-01', null, 'Scope 3.5 Restmüll (Richtwert)'),
  ('waste_organic',          'kg',    0.150000, '2024-01-01', null, 'Scope 3.5 Biomüll / Verderb (Richtwert)'),
  ('waste_recycling',        'kg',    0.030000, '2024-01-01', null, 'Scope 3.5 Wertstoff / Recycling (Richtwert)'),
  ('waste_bulky',            'kg',    0.500000, '2024-01-01', null, 'Scope 3.5 Sperrmüll (Richtwert)')
on conflict (category, unit, valid_from) do nothing;

notify pgrst, 'reload schema';
