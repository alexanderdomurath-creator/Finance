-- Innenaufträge: fortlaufende, rein numerische Auftragsnummern ab 10001 (vergeben durch die Datenbank).
-- Im Supabase SQL-Editor ausführen. Idempotent. Setzt supabase/co-cost-objects.sql voraus.
-- Die Nummer steht in fin_cost_objects.code (als Text, z. B. '10001'); die App zeigt sie als „10001 · Buenos Aires“.
-- Wird beim Anlegen eines Innenauftrags kein Code mitgegeben, vergibt der Trigger die nächste Nummer.
-- Bestehende Innenaufträge (z. B. IO-2027-ARGENTINIEN) behalten ihren Code.

create sequence if not exists fin_internal_order_seq start with 10001 minvalue 10001;

create or replace function fin_set_internal_order_number() returns trigger
language plpgsql as $$
begin
  if new.type = 'INTERNAL_ORDER' and (new.code is null or btrim(new.code) = '') then
    new.code := nextval('fin_internal_order_seq')::text;
  end if;
  return new;
end $$;

drop trigger if exists fin_internal_order_number on fin_cost_objects;
create trigger fin_internal_order_number before insert on fin_cost_objects
  for each row execute function fin_set_internal_order_number();

-- Innenaufträge brauchen eine Kostenstelle (Drilldown). Bestehende Altdaten ohne Zuordnung bleiben gültig (NOT VALID).
alter table fin_cost_objects drop constraint if exists fin_cost_objects_io_parent_chk;
alter table fin_cost_objects add constraint fin_cost_objects_io_parent_chk
  check (type <> 'INTERNAL_ORDER' or parent_cost_object_id is not null) not valid;

grant usage on sequence fin_internal_order_seq to authenticated;
notify pgrst, 'reload schema';
