-- Bereinigung der Aktiva-Kontenklasse 1xxx (Umlaufvermögen vs. Anlagevermögen nach SAP-FI-Logik).
-- Im Supabase SQL-Editor ausführen. Idempotent.
--
-- Zielzustand:
--   1300  Forderungen & Pfandguthaben (Sammelkonto)
--     1310  Forderungen (Auslagen / Splitwise)
--     1320  Pfandguthaben
--   1400  Vorräte (Amber Lagerbestand) (direkt bebuchbares Einzelkonto)
--   1500  Sachanlagen (Anlagevermögen) (Sammelkonto)
--     1510  Fahrräder & Fahrzeuge   (übernimmt Buchungen von 1410)
--     1520  Elektronik & Geräte     (übernimmt Buchungen von 1420)
--     1530  Möbel & Einrichtung     (übernimmt Buchungen von 1430)
--     1590  Sonstige Sachanlagen    (übernimmt Buchungen von 1490)

begin;

-- 1) Zielkonten anlegen / aktualisieren (je vorhandenem user_id in fin_accounts)
with target_accounts(id, name, account_class, parent_id, is_active) as (
  values
    ('1300', 'Forderungen & Pfandguthaben',       'asset', null,   true),
    ('1310', 'Forderungen (Auslagen / Splitwise)', 'asset', '1300', true),
    ('1320', 'Pfandguthaben',                      'asset', '1300', true),
    ('1400', 'Vorräte (Amber Lagerbestand)',       'asset', null,   true),
    ('1500', 'Sachanlagen (Anlagevermögen)',       'asset', null,   true),
    ('1510', 'Fahrräder & Fahrzeuge',              'asset', '1500', true),
    ('1520', 'Elektronik & Geräte',                'asset', '1500', true),
    ('1530', 'Möbel & Einrichtung',                'asset', '1500', true),
    ('1590', 'Sonstige Sachanlagen',               'asset', '1500', true)
),
users as (
  select distinct user_id from public.fin_accounts
)
update public.fin_accounts a
set
  name          = t.name,
  account_class = t.account_class,
  parent_id     = t.parent_id,
  is_active     = t.is_active
from target_accounts t
where a.id = t.id;

with target_accounts(id, name, account_class, parent_id, is_active) as (
  values
    ('1300', 'Forderungen & Pfandguthaben',       'asset', null,   true),
    ('1310', 'Forderungen (Auslagen / Splitwise)', 'asset', '1300', true),
    ('1320', 'Pfandguthaben',                      'asset', '1300', true),
    ('1400', 'Vorräte (Amber Lagerbestand)',       'asset', null,   true),
    ('1500', 'Sachanlagen (Anlagevermögen)',       'asset', null,   true),
    ('1510', 'Fahrräder & Fahrzeuge',              'asset', '1500', true),
    ('1520', 'Elektronik & Geräte',                'asset', '1500', true),
    ('1530', 'Möbel & Einrichtung',                'asset', '1500', true),
    ('1590', 'Sonstige Sachanlagen',               'asset', '1500', true)
),
users as (
  select distinct user_id from public.fin_accounts
)
insert into public.fin_accounts (id, user_id, name, account_class, parent_id, is_active)
select t.id, u.user_id, t.name, t.account_class, t.parent_id, t.is_active
from target_accounts t
cross join users u
where not exists (
  select 1 from public.fin_accounts e
  where e.id = t.id and e.user_id = u.user_id
);

-- 2) Bestehende Sachanlagen-Buchungen von 1410–1490 auf 1510–1590 umhängen
update public.fin_document_items
set account_id = case account_id
  when '1410' then '1510'
  when '1420' then '1520'
  when '1430' then '1530'
  when '1490' then '1590'
  else account_id
end
where account_id in ('1410', '1420', '1430', '1490');

-- Händler-Standardkonten (falls vorhanden) ebenfalls umhängen
update public.fin_merchants
set default_account_id = case default_account_id
  when '1410' then '1510'
  when '1420' then '1520'
  when '1430' then '1530'
  when '1490' then '1590'
  else default_account_id
end
where default_account_id in ('1410', '1420', '1430', '1490');

-- Stichwortregeln (falls Tabelle existiert) ebenfalls umhängen
do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'fin_category_rules'
  ) then
    execute $q$
      update public.fin_category_rules
      set account_id = case account_id
        when '1410' then '1510'
        when '1420' then '1520'
        when '1430' then '1530'
        when '1490' then '1590'
        else account_id
      end
      where account_id in ('1410', '1420', '1430', '1490')
    $q$;
  end if;
end $$;

-- 3) Falls eine Spalte is_summary existiert, explizit setzen (sonst leitet Stash Sammelkonten über parent_id ab)
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'fin_accounts' and column_name = 'is_summary'
  ) then
    execute $q$
      update public.fin_accounts
      set is_summary = case
        when id in ('1300', '1500') then true
        when id in ('1310', '1320', '1400', '1510', '1520', '1530', '1590') then false
        else is_summary
      end
      where id in ('1300', '1310', '1320', '1400', '1500', '1510', '1520', '1530', '1590')
    $q$;
  end if;
end $$;

-- 4) Alte Unterkonten 1311–1319, 1321–1329, 1330–1390 und 1410–1490 löschen, sofern unbebucht
delete from public.fin_accounts a
where (
    (a.id ~ '^13[1-9][0-9]$' and a.id not in ('1310', '1320'))
    or a.id ~ '^14[1-9][0-9]$'
  )
  and not exists (
    select 1 from public.fin_document_items i where i.account_id = a.id
  );

-- Bebuchte Alt-Konten (falls noch welche existieren) aus der Hierarchie lösen & deaktivieren
update public.fin_accounts
set parent_id = null, is_active = false
where (
    (id ~ '^13[1-9][0-9]$' and id not in ('1310', '1320'))
    or id ~ '^14[1-9][0-9]$'
  );

-- 5) Kontrolle: Kontenrahmen 1300–1590 inkl. Salden
select
  a.id,
  a.name,
  a.account_class,
  a.parent_id,
  a.is_active,
  count(i.id)::int as positionen,
  coalesce(round(sum(i.amount), 2), 0.00) as saldo
from public.fin_accounts a
left join public.fin_document_items i on i.account_id = a.id
where a.id ~ '^1[345][0-9]{2}$'
group by a.id, a.name, a.account_class, a.parent_id, a.is_active
order by a.id;

commit;
