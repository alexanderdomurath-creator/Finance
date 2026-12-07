-- Monatsabschluss-Wizard für Stash: period_closings + Preview-/Abschluss-RPCs
-- Idempotent ausführbar im Supabase SQL-Editor.

-- ---------- 1. Tabelle period_closings ----------
create table if not exists public.period_closings (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users on delete cascade,
  period          text not null check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  status          text not null default 'open' check (status in ('open', 'in_progress', 'closed', 'reopened')),
  is_locked       boolean not null default false,
  snapshot        jsonb not null default '{}'::jsonb,
  checklist_state jsonb not null default '{}'::jsonb,
  notes           text,
  closed_at       timestamptz,
  reopened_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (user_id, period)
);

create index if not exists period_closings_user_period_idx
  on public.period_closings (user_id, period desc);

alter table public.period_closings enable row level security;
drop policy if exists own_rows on public.period_closings;
create policy own_rows on public.period_closings
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

grant select, insert, update, delete on public.period_closings to authenticated;

-- ---------- 2. Hilfsfunktion: Periodengrenzen (YYYY-MM -> [start, end)) ----------
create or replace function public.fin_period_bounds(p_period text)
returns table (start_date date, end_date date)
language plpgsql
immutable
as $$
declare
  v_start date;
begin
  if p_period !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'Ungültiges Periodenformat: % (erwartet YYYY-MM)', p_period;
  end if;
  v_start := to_date(p_period || '-01', 'YYYY-MM-DD');
  return query select v_start, (v_start + interval '1 month')::date;
end;
$$;

-- ---------- 3. Preview-RPC für alle 5 Wizard-Schritte ----------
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

  -- Schritt 1b: Offene Bank-Belege im Monat (nicht 4990-only, z. B. status = 'open')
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

  -- Schritt 3: Konto 1400 (Vorräte) Saldo bis Periodenende + optionaler Material-Spiegel
  select coalesce(sum(i.amount), 0)
  into v_ledger_1400
  from public.fin_document_items i
  join public.fin_documents d on d.id = i.document_id
  where d.user_id = v_uid
    and d.status <> 'reversed'
    and i.account_id = '1400'
    and d.posting_date < v_end;

  if to_regclass('public.materials') is not null then
    v_materials_active := true;
    execute $q$
      select
        coalesce(sum(coalesce(stock_quantity, 0) * coalesce(moving_avg_price, 0)), 0),
        coalesce((
          select jsonb_agg(sub)
          from (
            select
              id,
              name,
              base_unit,
              coalesce(stock_quantity, 0) as stock_quantity,
              coalesce(moving_avg_price, 0) as moving_avg_price,
              round((coalesce(stock_quantity, 0) * coalesce(moving_avg_price, 0))::numeric, 2) as stock_value
            from public.materials
            where deleted_at is null
              and coalesce(stock_quantity, 0) > 0
            order by (coalesce(stock_quantity, 0) * coalesce(moving_avg_price, 0)) desc
            limit 5
          ) sub
        ), '[]'::jsonb)
      from public.materials
      where deleted_at is null
    $q$ into v_materials_value, v_top_materials;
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

-- ---------- 4. Idempotenter Monatsabschluss ----------
create or replace function public.fin_close_period(
  p_period text,
  p_checklist jsonb default '{}'::jsonb,
  p_lock boolean default true,
  p_notes text default null
)
returns public.period_closings
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_preview jsonb;
  v_row public.period_closings;
begin
  if v_uid is null then
    raise exception 'Nicht angemeldet';
  end if;

  v_preview := public.fin_period_preview(p_period);

  insert into public.period_closings (
    user_id, period, status, is_locked, snapshot, checklist_state, notes, closed_at, updated_at
  )
  values (
    v_uid,
    p_period,
    'closed',
    coalesce(p_lock, true),
    coalesce(v_preview->'kpis', '{}'::jsonb),
    coalesce(p_checklist, '{}'::jsonb),
    p_notes,
    now(),
    now()
  )
  on conflict (user_id, period) do update
    set status = 'closed',
        is_locked = coalesce(p_lock, true),
        snapshot = excluded.snapshot,
        checklist_state = excluded.checklist_state,
        notes = coalesce(excluded.notes, public.period_closings.notes),
        closed_at = now(),
        updated_at = now()
  returning * into v_row;

  return v_row;
end;
$$;

-- ---------- 5. Periode wieder öffnen (für Korrekturen) ----------
create or replace function public.fin_reopen_period(p_period text)
returns public.period_closings
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.period_closings;
begin
  if v_uid is null then
    raise exception 'Nicht angemeldet';
  end if;

  update public.period_closings
  set status = 'reopened',
      is_locked = false,
      reopened_at = now(),
      updated_at = now()
  where user_id = v_uid and period = p_period
  returning * into v_row;

  if v_row.id is null then
    raise exception 'Kein Abschluss für Periode % gefunden', p_period;
  end if;

  return v_row;
end;
$$;

grant execute on function public.fin_period_bounds(text) to authenticated;
grant execute on function public.fin_period_preview(text) to authenticated;
grant execute on function public.fin_close_period(text, jsonb, boolean, text) to authenticated;
grant execute on function public.fin_reopen_period(text) to authenticated;

notify pgrst, 'reload schema';
