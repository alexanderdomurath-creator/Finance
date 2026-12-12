-- Massen-Umbuchung (Storno & Neu) für die bereinigten 1xxx-Aktiva-Konten.
-- Im Supabase SQL-Editor ausführen. Idempotent (überspringt bereits umgebuchte/stornierte Belege).
--
-- Mapping Alt -> Neu auf Basis der geänderten Konten:
--   1410 -> 1510  (Fahrräder & Fahrzeuge)
--   1420 -> 1520  (Elektronik & Geräte)
--   1430 -> 1530  (Möbel & Einrichtung)
--   1490 -> 1590  (Sonstige Sachanlagen)
--   1330 -> 1530, 1390 -> 1590 (alte Sachanlagen-Unterkonten unter 1300)
--   1310 -> 1510, 1320 -> 1520 (nur falls der Kontoname noch NICHT Forderungen/Pfand ist)

begin;

-- 1) Zielkonten 1500–1590 sicherstellen (falls noch nicht vorhanden)
with target_accounts(id, name, account_class, parent_id, is_active) as (
  values
    ('1500', 'Sachanlagen (Anlagevermögen)', 'asset', null,   true),
    ('1510', 'Fahrräder & Fahrzeuge',        'asset', '1500', true),
    ('1520', 'Elektronik & Geräte',          'asset', '1500', true),
    ('1530', 'Möbel & Einrichtung',          'asset', '1500', true),
    ('1590', 'Sonstige Sachanlagen',         'asset', '1500', true)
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

-- 2) Massen-Umbuchung per Storno & Neu (wahrt Unveränderbarkeit der Belege)
do $$
declare
  v_doc          record;
  v_rev_id       uuid;
  v_new_id       uuid;
  v_has_co       boolean;
  v_has_accrual  boolean;
  v_count        int := 0;
begin
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'fin_document_items' and column_name = 'cost_object_id'
  ) into v_has_co;

  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'fin_document_items' and column_name = 'accrual_months'
  ) into v_has_accrual;

  -- Temporäre Mapping-Tabelle für diesen Lauf
  create temp table tmp_acc_map (
    old_id text primary key,
    new_id text not null
  ) on commit drop;

  insert into tmp_acc_map (old_id, new_id) values
    ('1410', '1510'),
    ('1420', '1520'),
    ('1430', '1530'),
    ('1490', '1590'),
    ('1330', '1530'),
    ('1390', '1590');

  -- 1310/1320 nur mappen, falls sie im Altbestand noch Sachanlagen waren (nicht Forderungen/Pfand)
  if exists (
    select 1 from public.fin_accounts
    where id = '1310' and name !~* '(forderung|auslage|splitwise)'
  ) then
    insert into tmp_acc_map (old_id, new_id) values ('1310', '1510')
    on conflict (old_id) do nothing;
  end if;

  if exists (
    select 1 from public.fin_accounts
    where id = '1320' and name !~* 'pfand'
  ) then
    insert into tmp_acc_map (old_id, new_id) values ('1320', '1520')
    on conflict (old_id) do nothing;
  end if;

  for v_doc in
    select distinct d.*
    from public.fin_documents d
    join public.fin_document_items i on i.document_id = d.id
    join tmp_acc_map m on m.old_id = i.account_id
    where d.status <> 'reversed'
      and d.reversed_by_doc_id is null
      and not exists (
        select 1 from public.fin_documents r
        where r.raw_hash = 'reclass:' || d.id::text
          and r.user_id = d.user_id
      )
    order by d.posting_date, d.id
  loop
    -- a) Stornobeleg anlegen
    insert into public.fin_documents (
      user_id, doc_date, posting_date, merchant_id, total_amount, status, source, ember_receipt_id
    ) values (
      v_doc.user_id, current_date, current_date, v_doc.merchant_id, v_doc.total_amount, 'reversed', v_doc.source, v_doc.ember_receipt_id
    )
    returning id into v_rev_id;

    insert into public.fin_document_items (user_id, document_id, line_no, account_id, amount, tax_amount, description)
    select v_doc.user_id, v_rev_id, line_no, account_id, -amount, -coalesce(tax_amount, 0), 'STORNO: ' || coalesce(description, '')
    from public.fin_document_items
    where document_id = v_doc.id;

    update public.fin_documents
    set status = 'reversed', reversed_by_doc_id = v_rev_id
    where id = v_doc.id;

    -- b) Neuen ausgeglichenen Beleg mit Zielkonten anlegen
    insert into public.fin_documents (
      user_id, doc_date, posting_date, merchant_id, total_amount, status, source, raw_hash, ember_receipt_id
    ) values (
      v_doc.user_id, v_doc.doc_date, v_doc.posting_date, v_doc.merchant_id, v_doc.total_amount,
      'cleared', v_doc.source, 'reclass:' || v_doc.id::text, v_doc.ember_receipt_id
    )
    returning id into v_new_id;

    if v_has_co and v_has_accrual then
      insert into public.fin_document_items (
        user_id, document_id, line_no, account_id, amount, tax_amount, description, cost_object_id, accrual_months
      )
      select
        v_doc.user_id, v_new_id, i.line_no, coalesce(m.new_id, i.account_id),
        i.amount, coalesce(i.tax_amount, 0), i.description, i.cost_object_id, i.accrual_months
      from public.fin_document_items i
      left join tmp_acc_map m on m.old_id = i.account_id
      where i.document_id = v_doc.id;
    else
      insert into public.fin_document_items (
        user_id, document_id, line_no, account_id, amount, tax_amount, description
      )
      select
        v_doc.user_id, v_new_id, i.line_no, coalesce(m.new_id, i.account_id),
        i.amount, coalesce(i.tax_amount, 0), i.description
      from public.fin_document_items i
      left join tmp_acc_map m on m.old_id = i.account_id
      where i.document_id = v_doc.id;
    end if;

    v_count := v_count + 1;
  end loop;

  -- 3) Händler-Standardkonten und Stichwortregeln ebenfalls umhängen
  update public.fin_merchants mer
  set default_account_id = m.new_id
  from tmp_acc_map m
  where mer.default_account_id = m.old_id;

  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'fin_category_rules'
  ) then
    execute $q$
      update public.fin_category_rules r
      set account_id = m.new_id
      from tmp_acc_map m
      where r.account_id = m.old_id
    $q$;
  end if;

  raise notice 'Massen-Umbuchung abgeschlossen: % Beleg(e) per Storno & Neu umgebucht.', v_count;
end $$;

-- 4) Kontrolle: Aktive Salden auf 1300–1590 nach Umbuchung
select
  a.id,
  a.name,
  a.parent_id,
  a.is_active,
  count(i.id)::int as aktive_positionen,
  coalesce(round(sum(i.amount), 2), 0.00) as saldo
from public.fin_accounts a
left join public.fin_document_items i on i.account_id = a.id
left join public.fin_documents d on d.id = i.document_id and d.status <> 'reversed'
where a.id ~ '^1[345][0-9]{2}$'
  and (i.id is null or d.id is not null)
group by a.id, a.name, a.parent_id, a.is_active
order by a.id;

commit;
