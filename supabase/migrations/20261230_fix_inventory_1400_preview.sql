-- Fix für Schritt 3 (Inventur 1400) in public.fin_period_preview:
-- 1. Stichtags-/Perioden-Guard: Keine ember-Live-Bestände für Perioden vor 2026-11
--    bzw. ohne historische material_documents / materials bis zum Periodenende.
-- 2. Korrekte Bewertung nach Preisbasis (yield_quantity):
--    moving_avg_price in ember gilt je yield_quantity (Standard 100 bei g/ml, 1 bei diskreten Einheiten).
-- Idempotent ausführbar im Supabase SQL-Editor.

create or replace function public.fin_period_preview(p_period text)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_start date;
  v_end date;
  v_closing jsonb;
  v_open_ember jsonb;
  v_open_bank jsonb;
  v_items_4990 jsonb;
  v_materials_active boolean := false;
  v_has_history boolean := false;
  v_top_materials jsonb := '[]'::jsonb;
  v_materials_value numeric(14,2) := 0;
  v_ledger_1400 numeric(14,2) := 0;
  v_co2_total numeric(14,3) := 0;
  v_co2_offset numeric(14,3) := 0;
  v_co2_count int := 0;
  v_income numeric(14,2) := 0;
  v_expenses numeric(14,2) := 0;
  v_savings numeric(14,2) := 0;
  v_savings_rate numeric(6,1) := 0;
begin
  if v_uid is null then
    raise exception 'Nicht angemeldet';
  end if;

  select b.start_date, b.end_date into v_start, v_end
  from public.fin_period_bounds(p_period) b;

  -- Bestehender Abschluss-Datensatz
  select to_jsonb(pc) into v_closing
  from public.period_closings pc
  where pc.user_id = v_uid and pc.period = p_period;

  -- Schritt 1a: Offene ember_receipt-Belege bis Periodenende
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', d.id,
    'doc_date', d.doc_date,
    'posting_date', d.posting_date,
    'total_amount', d.total_amount,
    'merchant_name', coalesce(m.name, 'Unbekannt'),
    'notes', d.notes
  ) order by d.posting_date desc), '[]'::jsonb)
  into v_open_ember
  from public.fin_documents d
  left join public.fin_merchants m on m.id = d.merchant_id
  where d.user_id = v_uid
    and d.source = 'ember_receipt'
    and d.status = 'open'
    and d.posting_date < v_end;

  -- Schritt 1b: Offene Bank-Belege im Monat
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', d.id,
    'doc_date', d.doc_date,
    'posting_date', d.posting_date,
    'total_amount', d.total_amount,
    'merchant_name', coalesce(m.name, 'Bankbuchung'),
    'notes', d.notes
  ) order by d.posting_date desc), '[]'::jsonb)
  into v_open_bank
  from public.fin_documents d
  left join public.fin_merchants m on m.id = d.merchant_id
  where d.user_id = v_uid
    and d.source = 'bank_import'
    and d.status = 'open'
    and d.posting_date >= v_start
    and d.posting_date < v_end;

  -- Schritt 2: Positionen auf Klärungskonto 4990 im Monat (nur aktive Belege)
  select coalesce(jsonb_agg(jsonb_build_object(
    'item_id', i.id,
    'document_id', d.id,
    'doc_date', d.doc_date,
    'posting_date', d.posting_date,
    'amount', i.amount,
    'description', coalesce(i.description, ''),
    'cost_object_id', i.cost_object_id,
    'source', d.source,
    'merchant_id', d.merchant_id,
    'merchant_name', coalesce(m.name, 'Unbekannt')
  ) order by d.posting_date desc, i.line_no asc), '[]'::jsonb)
  into v_items_4990
  from public.fin_document_items i
  join public.fin_documents d on d.id = i.document_id
  left join public.fin_merchants m on m.id = d.merchant_id
  where d.user_id = v_uid
    and d.status <> 'reversed'
    and i.account_id = '4990'
    and d.posting_date >= v_start
    and d.posting_date < v_end;

  -- Schritt 3: Konto 1400 (Vorräte) Saldo bis Periodenende + ember-Materialspiegel (mit Stichtags-Guard & Preisbasis)
  select coalesce(sum(i.amount), 0)
  into v_ledger_1400
  from public.fin_document_items i
  join public.fin_documents d on d.id = i.document_id
  where d.user_id = v_uid
    and d.status <> 'reversed'
    and i.account_id = '1400'
    and d.posting_date < v_end;

  if p_period >= '2026-11' and to_regclass('public.materials') is not null then
    -- Prüfe, ob bis zum Periodenende überhaupt ember-Bestände/Bewegungen existierten
    if to_regclass('public.material_documents') is not null then
      execute $h$
        select exists (
          select 1
          from public.material_documents
          where coalesce(is_reversed, false) = false
            and created_at < $1::timestamptz
        )
      $h$ into v_has_history using v_end;
    else
      execute $h$
        select exists (
          select 1
          from public.materials
          where deleted_at is null
            and coalesce(stock_quantity, 0) > 0
            and created_at < $1::timestamptz
        )
      $h$ into v_has_history using v_end;
    end if;

    if v_has_history then
      v_materials_active := true;
      execute $q$
        with priced as (
          select
            id,
            name,
            base_unit,
            coalesce(yield_quantity, 100) as yield_quantity,
            case
              when lower(btrim(coalesce(base_unit, ''))) in (
                'stk', 'stk.', 'stück', 'st', 'st.', 'pcs', 'pc',
                'blatt', 'wl', 'tabs', 'tab', 'gänge', 'gang',
                'tropfen', 'hub', 'portion', 'pack', 'pck', 'fl', 'flasche', 'glas', 'dose'
              ) then 1::numeric
              when coalesce(yield_quantity, 0) > 0 then yield_quantity::numeric
              when lower(btrim(coalesce(base_unit, ''))) in ('g', 'ml') then 100::numeric
              else 1::numeric
            end as price_basis,
            coalesce(stock_quantity, 0)::numeric as stock_quantity,
            coalesce(moving_avg_price, 0)::numeric as moving_avg_price
          from public.materials
          where deleted_at is null
            and coalesce(stock_quantity, 0) > 0
            and created_at < $1::timestamptz
        )
        select
          coalesce(sum((stock_quantity / price_basis) * moving_avg_price), 0),
          coalesce((
            select jsonb_agg(sub)
            from (
              select
                id,
                name,
                base_unit,
                yield_quantity,
                price_basis,
                stock_quantity,
                moving_avg_price,
                round(((stock_quantity / price_basis) * moving_avg_price)::numeric, 2) as stock_value
              from priced
              order by ((stock_quantity / price_basis) * moving_avg_price) desc
              limit 5
            ) sub
          ), '[]'::jsonb)
        from priced
      $q$ into v_materials_value, v_top_materials using v_end;
    end if;
  end if;

  -- Schritt 4: CO2-Ledger im Monat
  select
    coalesce(sum(case when not coalesce(is_offset_or_feedin, false) then co2e_kg else 0 end), 0),
    coalesce(sum(case when coalesce(is_offset_or_feedin, false) then co2e_kg else 0 end), 0),
    count(*)
  into v_co2_total, v_co2_offset, v_co2_count
  from public.carbon_ledger
  where user_id = v_uid
    and coalesce(status, 'active') <> 'reversed'
    and booking_date >= v_start
    and booking_date < v_end;

  -- Schritt 5: Kennzahlen (Soll = +, Haben = -)
  select
    coalesce(sum(case when a.account_class = 'revenue' then -i.amount else 0 end), 0),
    coalesce(sum(case when a.account_class = 'expense' then  i.amount else 0 end), 0)
  into v_income, v_expenses
  from public.fin_document_items i
  join public.fin_documents d on d.id = i.document_id
  join public.fin_accounts a on a.id = i.account_id and a.user_id = d.user_id
  where d.user_id = v_uid
    and d.status <> 'reversed'
    and d.posting_date >= v_start
    and d.posting_date < v_end;

  v_savings := v_income - v_expenses;
  if v_income > 0 then
    v_savings_rate := round((v_savings / v_income) * 100.0, 1);
  end if;

  return jsonb_build_object(
    'period', p_period,
    'start_date', v_start,
    'end_date', v_end,
    'closing', v_closing,
    'open_ember_docs', v_open_ember,
    'open_bank_docs', v_open_bank,
    'items_4990', v_items_4990,
    'inventory_1400', jsonb_build_object(
      'materials_active', v_materials_active,
      'materials_value', round(v_materials_value, 2),
      'materials_value_basis', 'yield_quantity',
      'ledger_balance_1400', round(v_ledger_1400, 2),
      'top_materials', v_top_materials
    ),
    'co2_checks', jsonb_build_object(
      'total_kg', round(v_co2_total, 2),
      'offset_kg', round(v_co2_offset, 2),
      'entry_count', v_co2_count
    ),
    'kpis', jsonb_build_object(
      'period', p_period,
      'income', round(v_income, 2),
      'expenses', round(v_expenses, 2),
      'savings', round(v_savings, 2),
      'savings_rate_pct', v_savings_rate,
      'inventory_1400_value', case when v_materials_active and v_materials_value > 0 then round(v_materials_value, 2) else round(v_ledger_1400, 2) end,
      'co2_total_kg', round(v_co2_total, 2),
      'open_4990_count', jsonb_array_length(v_items_4990),
      'open_ember_count', jsonb_array_length(v_open_ember)
    )
  );
end;
$$;

grant execute on function public.fin_period_preview(text) to authenticated;

notify pgrst, 'reload schema';
