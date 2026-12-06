-- Optionale Erweiterung für fin_category_rules: „Kontierungsobjekt manuell“ je Ableitungsregel.
-- Im Supabase SQL-Editor ausführen. Idempotent.

alter table if exists fin_category_rules
  add column if not exists manual_cost_object boolean not null default false;

notify pgrst, 'reload schema';
