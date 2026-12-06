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
    when name ~* '(^|[^a-zA-ZäöüÄÖÜß])jan(uar)?([^a-zA-ZäöüÄÖÜß]|$)'         then 1
    when name ~* '(^|[^a-zA-ZäöüÄÖÜß])feb(ruar)?([^a-zA-ZäöüÄÖÜß]|$)'        then 2
    when name ~* '(^|[^a-zA-ZäöüÄÖÜß])(m(ä|Ä|ae)rz|m(ä|Ä)r)([^a-zA-ZäöüÄÖÜß]|$)' then 3
    when name ~* '(^|[^a-zA-ZäöüÄÖÜß])apr(il)?([^a-zA-ZäöüÄÖÜß]|$)'          then 4
    when name ~* '(^|[^a-zA-ZäöüÄÖÜß])mai([^a-zA-ZäöüÄÖÜß]|$)'               then 5
    when name ~* '(^|[^a-zA-ZäöüÄÖÜß])jun(i)?([^a-zA-ZäöüÄÖÜß]|$)'           then 6
    when name ~* '(^|[^a-zA-ZäöüÄÖÜß])jul(i)?([^a-zA-ZäöüÄÖÜß]|$)'           then 7
    when name ~* '(^|[^a-zA-ZäöüÄÖÜß])aug(ust)?([^a-zA-ZäöüÄÖÜß]|$)'         then 8
    when name ~* '(^|[^a-zA-ZäöüÄÖÜß])sep(t(ember)?)?([^a-zA-ZäöüÄÖÜß]|$)'   then 9
    when name ~* '(^|[^a-zA-ZäöüÄÖÜß])okt(ober)?([^a-zA-ZäöüÄÖÜß]|$)'        then 10
    when name ~* '(^|[^a-zA-ZäöüÄÖÜß])nov(ember)?([^a-zA-ZäöüÄÖÜß]|$)'       then 11
    when name ~* '(^|[^a-zA-ZäöüÄÖÜß])dez(ember)?([^a-zA-ZäöüÄÖÜß]|$)'       then 12
    else null
  end
where type = 'INTERNAL_ORDER'
  and period_year is null
  and period_month is null
  and name ~* '(^|[^a-zA-ZäöüÄÖÜß])(jan(uar)?|feb(ruar)?|m(ä|Ä|ae)rz|m(ä|Ä)r|apr(il)?|mai|jun(i)?|jul(i)?|aug(ust)?|sep(t(ember)?)?|okt(ober)?|nov(ember)?|dez(ember)?)([^a-zA-ZäöüÄÖÜß]|$)';

notify pgrst, 'reload schema';
