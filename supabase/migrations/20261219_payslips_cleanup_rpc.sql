-- Migration: Idempotente Lösch-RPC für Gehalts- & Brutto-Netto-Daten
-- Im Supabase SQL-Editor ausführen. Idempotent.
-- Schützt ausdrücklich normale Bankeingänge (source = 'bank_import') auf Konto 3000
-- sowie sämtliche ember-Belege (source = 'ember_receipt' / ember_receipt_id IS NOT NULL).

create or replace function fin_delete_payslip_data(
  p_mode text default 'all',
  p_reverse_linked_manual boolean default false
)
returns jsonb
language plpgsql
security invoker
as $$
declare
  v_uid uuid := auth.uid();
  v_mode text := lower(coalesce(nullif(trim(p_mode), ''), 'all'));
  v_deleted_payslips int := 0;
  v_reversed_docs int := 0;
  v_doc_id uuid;
  v_linked_ids uuid[] := '{}'::uuid[];
begin
  if v_uid is null then
    raise exception 'Nicht angemeldet (auth.uid() ist null).';
  end if;

  if v_mode not in ('imports_only', 'all') then
    raise exception 'Ungültiger Löschmodus: % (erlaubt: imports_only, all)', v_mode;
  end if;

  -- Falls Tabelle fin_payslips existiert: verknüpfte IDs vor dem Löschen merken
  if to_regclass('public.fin_payslips') is not null then
    select coalesce(array_agg(distinct matched_document_id), '{}'::uuid[])
      into v_linked_ids
      from public.fin_payslips
     where user_id = v_uid
       and matched_document_id is not null;
  end if;

  -- Optional: explizit als Gehaltsabrechnung angelegte, offene manuelle
  -- Verrechnungsbelege (Soll 1900 / Haben 3000, ohne ember_receipt_id) stornieren
  if v_mode = 'all' and p_reverse_linked_manual then
    for v_doc_id in
      select d.id
        from public.fin_documents d
       where d.user_id = v_uid
         and d.source = 'manual'
         and d.status = 'open'
         and d.ember_receipt_id is null
         and (
           d.id = any(v_linked_ids)
           or exists (
             select 1
               from public.fin_document_items i
              where i.document_id = d.id
                and i.description ilike 'Gehaltsabrechnung %'
           )
         )
         and (
           select count(*)
             from public.fin_document_items i
            where i.document_id = d.id
         ) = 2
         and exists (
           select 1
             from public.fin_document_items i
            where i.document_id = d.id
              and i.account_id = '1900'
              and i.amount > 0
         )
         and exists (
           select 1
             from public.fin_document_items i
            where i.document_id = d.id
              and i.account_id = '3000'
              and i.amount < 0
         )
    loop
      perform public.fin_reverse_document(v_doc_id);
      v_reversed_docs := v_reversed_docs + 1;
    end loop;
  end if;

  -- Gehaltsabrechnungen / Imports löschen (idempotent)
  if to_regclass('public.fin_payslips') is not null then
    delete from public.fin_payslips
     where user_id = v_uid;
    get diagnostics v_deleted_payslips = row_count;
  end if;

  return jsonb_build_object(
    'mode', v_mode,
    'deleted_payslips', v_deleted_payslips,
    'reversed_docs', v_reversed_docs
  );
end;
$$;

grant execute on function fin_delete_payslip_data(text, boolean) to authenticated;

notify pgrst, 'reload schema';
