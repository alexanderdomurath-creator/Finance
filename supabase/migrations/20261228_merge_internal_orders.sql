-- Auftragsharmonisierung (Merge von statistischen Innenaufträgen)
-- Im Supabase SQL-Editor ausführen. Idempotent.
-- Setzt supabase/co-cost-objects.sql voraus.
--
-- Bucht alle verknüpften Referenzen eines Quell-Innenauftrags atomar auf einen
-- Ziel-Innenauftrag um und löscht anschließend den Quellauftrag.
-- Bilanz, GuV, Sachkonten und Kostenstellen bleiben unberührt; es ändert sich
-- ausschließlich die Referenz auf den Innenauftrag.
--
-- Berücksichtigte Tabellen (optionale Module werden per to_regclass abgesichert):
--   1. public.fin_document_items.cost_object_id   (Hauptbuch-Belegzeilen, FK -> fin_cost_objects.id)
--   2. public.carbon_ledger.cost_object_id        (CO2e-Ledger, FK -> fin_cost_objects.id ON DELETE RESTRICT)
--   3. public.fin_invoices.cost_object_id         (Eingangsrechnungen, FK -> fin_cost_objects.id)
--   4. public.fin_merchants.default_cost_object_id (Händler-Standardkontierung, FK -> fin_cost_objects.id)
--   5. public.time_ledger.internal_order          (ILV-Zeiterfassung, Textspalte = fin_cost_objects.code)

CREATE OR REPLACE FUNCTION public.merge_internal_orders(
  p_source_order_id uuid,
  p_target_order_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id          uuid := auth.uid();
  v_source           public.fin_cost_objects%ROWTYPE;
  v_target           public.fin_cost_objects%ROWTYPE;
  v_moved_entries    integer := 0;
  v_moved_carbon     integer := 0;
  v_moved_invoices   integer := 0;
  v_moved_merchants  integer := 0;
  v_moved_time       integer := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Nicht angemeldet.' USING ERRCODE = '42501';
  END IF;

  IF p_source_order_id IS NULL OR p_target_order_id IS NULL THEN
    RAISE EXCEPTION 'Quell- und Zielauftrag müssen angegeben werden.' USING ERRCODE = '22023';
  END IF;

  IF p_source_order_id = p_target_order_id THEN
    RAISE EXCEPTION 'Quell- und Zielauftrag dürfen nicht identisch sein.' USING ERRCODE = '22023';
  END IF;

  -- Deterministische Sperrreihenfolge gegen Deadlocks bei parallelen Merges
  IF p_source_order_id < p_target_order_id THEN
    SELECT * INTO v_source
    FROM public.fin_cost_objects
    WHERE id = p_source_order_id AND user_id = v_user_id
    FOR UPDATE;

    SELECT * INTO v_target
    FROM public.fin_cost_objects
    WHERE id = p_target_order_id AND user_id = v_user_id
    FOR UPDATE;
  ELSE
    SELECT * INTO v_target
    FROM public.fin_cost_objects
    WHERE id = p_target_order_id AND user_id = v_user_id
    FOR UPDATE;

    SELECT * INTO v_source
    FROM public.fin_cost_objects
    WHERE id = p_source_order_id AND user_id = v_user_id
    FOR UPDATE;
  END IF;

  IF v_source.id IS NULL THEN
    RAISE EXCEPTION 'Quellauftrag nicht gefunden.' USING ERRCODE = 'P0002';
  END IF;

  IF v_target.id IS NULL THEN
    RAISE EXCEPTION 'Zielauftrag nicht gefunden.' USING ERRCODE = 'P0002';
  END IF;

  IF v_source.type <> 'INTERNAL_ORDER' OR v_target.type <> 'INTERNAL_ORDER' THEN
    RAISE EXCEPTION 'Es können nur Innenaufträge (INTERNAL_ORDER) zusammengeführt werden.' USING ERRCODE = '22023';
  END IF;

  -- 1. Hauptbuch-Belegpositionen umhängen (inkl. stornierter Belege, damit keine verwaisten Referenzen bleiben)
  UPDATE public.fin_document_items i
  SET cost_object_id = p_target_order_id
  WHERE i.cost_object_id = p_source_order_id
    AND EXISTS (
      SELECT 1
      FROM public.fin_documents d
      WHERE d.id = i.document_id
        AND d.user_id = v_user_id
    );
  GET DIAGNOSTICS v_moved_entries = ROW_COUNT;

  -- 2. CO2e-Ledger umhängen (wichtig: FK hat ON DELETE RESTRICT)
  IF to_regclass('public.carbon_ledger') IS NOT NULL THEN
    EXECUTE $sql$
      UPDATE public.carbon_ledger
      SET cost_object_id = $1
      WHERE cost_object_id = $2
        AND user_id = $3
    $sql$
    USING p_target_order_id, p_source_order_id, v_user_id;
    GET DIAGNOSTICS v_moved_carbon = ROW_COUNT;
  END IF;

  -- 3. Eingangsrechnungen umhängen (falls AP-Modul vorhanden)
  IF to_regclass('public.fin_invoices') IS NOT NULL THEN
    EXECUTE $sql$
      UPDATE public.fin_invoices
      SET cost_object_id = $1
      WHERE cost_object_id = $2
        AND user_id = $3
    $sql$
    USING p_target_order_id, p_source_order_id, v_user_id;
    GET DIAGNOSTICS v_moved_invoices = ROW_COUNT;
  END IF;

  -- 4. Händler-Standardkontierung umhängen (falls Spalte vorhanden)
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'fin_merchants'
      AND column_name = 'default_cost_object_id'
  ) THEN
    EXECUTE $sql$
      UPDATE public.fin_merchants
      SET default_cost_object_id = $1
      WHERE default_cost_object_id = $2
        AND user_id = $3
    $sql$
    USING p_target_order_id, p_source_order_id, v_user_id;
    GET DIAGNOSTICS v_moved_merchants = ROW_COUNT;
  END IF;

  -- 5. ILV-Zeiterfassung umhängen (referenziert den Auftrag über seinen Code)
  IF to_regclass('public.time_ledger') IS NOT NULL
     AND v_source.code IS NOT NULL
     AND v_target.code IS NOT NULL THEN
    EXECUTE $sql$
      UPDATE public.time_ledger
      SET internal_order = $1
      WHERE internal_order = $2
        AND user_id = $3
    $sql$
    USING v_target.code, v_source.code, v_user_id;
    GET DIAGNOSTICS v_moved_time = ROW_COUNT;
  END IF;

  -- 6. Quellauftrag löschen
  DELETE FROM public.fin_cost_objects
  WHERE id = p_source_order_id
    AND user_id = v_user_id
    AND type = 'INTERNAL_ORDER';

  RETURN jsonb_build_object(
    'status', 'ok',
    'moved_entries', v_moved_entries,
    'moved_carbon', v_moved_carbon,
    'moved_invoices', v_moved_invoices,
    'moved_merchants', v_moved_merchants,
    'moved_time', v_moved_time,
    'deleted_order_id', p_source_order_id,
    'target_order_id', p_target_order_id,
    'deleted_order_code', v_source.code,
    'target_order_code', v_target.code
  );
END;
$$;

REVOKE ALL ON FUNCTION public.merge_internal_orders(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.merge_internal_orders(uuid, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
