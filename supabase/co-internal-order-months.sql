-- Innenaufträge: optionaler Monats- und Jahresbezug im Stammsatz (z. B. Monat = 12, Jahr = 2026).
-- Im Supabase SQL-Editor ausführen. Idempotent. Setzt supabase/co-cost-objects.sql voraus.

alter table fin_cost_objects
  add column if not exists period_year  int,
  add column if not exists period_month int;

alter table fin_cost_objects drop constraint if exists fin_cost_objects_period_year_chk;
alter table fin_cost_objects add constraint fin_cost_objects_period_year_chk
  check (period_year is null or (period_year between 2000 and 2100));

alter table fin_cost_objects drop constraint if exists fin_cost_objects_period_month_chk;
alter table fin_cost_objects add constraint fin_cost_objects_period_month_chk
  check (period_month is null or (period_month between 1 and 12));

alter table fin_cost_objects drop constraint if exists fin_cost_objects_period_pair_chk;
alter table fin_cost_objects add constraint fin_cost_objects_period_pair_chk
  check (period_month is null or period_year is not null);

create index if not exists fin_cost_objects_period_idx
  on fin_cost_objects (period_year, period_month)
  where period_year is not null;

notify pgrst, 'reload schema';
