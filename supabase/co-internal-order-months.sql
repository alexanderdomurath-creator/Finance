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

-- Bestehende Innenaufträge (2026): Monat automatisch aus der Bezeichnung (name) übernehmen,
-- sofern noch kein Jahr/Monat gesetzt ist. Idempotent.
update fin_cost_objects
set
  period_year  = 2026,
  period_month = case
    when name ~* '(^|[^[:alpha:]])jan(uar)?([^[:alpha:]]|$)'       then 1
    when name ~* '(^|[^[:alpha:]])feb(ruar)?([^[:alpha:]]|$)'      then 2
    when name ~* '(^|[^[:alpha:]])(m(ä|ae)rz|mär)([^[:alpha:]]|$)' then 3
    when name ~* '(^|[^[:alpha:]])apr(il)?([^[:alpha:]]|$)'        then 4
    when name ~* '(^|[^[:alpha:]])mai([^[:alpha:]]|$)'             then 5
    when name ~* '(^|[^[:alpha:]])jun(i)?([^[:alpha:]]|$)'         then 6
    when name ~* '(^|[^[:alpha:]])jul(i)?([^[:alpha:]]|$)'         then 7
    when name ~* '(^|[^[:alpha:]])aug(ust)?([^[:alpha:]]|$)'       then 8
    when name ~* '(^|[^[:alpha:]])sep(t(ember)?)?([^[:alpha:]]|$)' then 9
    when name ~* '(^|[^[:alpha:]])okt(ober)?([^[:alpha:]]|$)'      then 10
    when name ~* '(^|[^[:alpha:]])nov(ember)?([^[:alpha:]]|$)'     then 11
    when name ~* '(^|[^[:alpha:]])dez(ember)?([^[:alpha:]]|$)'     then 12
    else null
  end
where type = 'INTERNAL_ORDER'
  and period_year is null
  and period_month is null
  and name ~* '(^|[^[:alpha:]])(jan(uar)?|feb(ruar)?|m(ä|ae)rz|mär|apr(il)?|mai|jun(i)?|jul(i)?|aug(ust)?|sep(t(ember)?)?|okt(ober)?|nov(ember)?|dez(ember)?)([^[:alpha:]]|$)';

notify pgrst, 'reload schema';
