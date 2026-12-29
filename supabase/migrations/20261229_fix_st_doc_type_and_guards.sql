-- =============================================================================
-- Migration: Behebung der fehlerhaften ST-Klassifizierung & Storno-auf-Storno-Guards
-- Datei: supabase/migrations/20261229_fix_st_doc_type_and_guards.sql
--
-- Ursachen (Root Cause):
--   1. In 20261227_doc_numbers_backfill_and_trigger.sql klassifizierten sowohl der
--      Backfill-UPDATE als auch der BEFORE INSERT-Trigger fin_documents_assign_doc_number()
--      JEDEN Beleg mit (status = 'reversed' OR reversed_by_doc_id IS NOT NULL) als 'ST'.
--      Dadurch erhielten stornierte Original-/Reclass-Belege (inkl. Bank-raw_hash,
--      reclass:<id>, dms_ref) fälschlich doc_type = 'ST' -> scheinbare ST -> ST-Kaskaden
--      und „verwaiste“ ST-Belege mit Bank-raw_hash / dms_ref.
--   2. fin_reverse_document, fin_reclassify_document und fin_sync_ember_versioned_document
--      prüften nur (status = 'reversed' OR reversed_by_doc_id IS NOT NULL), aber nicht
--      doc_type = 'ST', reversal_of_key IS NOT NULL oder source = 'reversal', und setzten
--      beim INSERT des Gegenbelegs keinen expliziten doc_type = 'ST' / source = 'reversal'.
--
-- Vollständig idempotent. Verändert keine bestehenden Belege (Bestandsdaten-Korrektur
-- erfolgt separat über supabase/cleanup-st-doc-type-dry-run.sql).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. BEFORE INSERT-Trigger: ST nur noch für echte Stornobelege vergeben,
--    niemals allein wegen status = 'reversed' oder reversed_by_doc_id IS NOT NULL.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fin_documents_assign_doc_number()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_doc_type text;
  v_gjahr int;
  v_next_no int;
BEGIN
  v_doc_type := NULLIF(UPPER(BTRIM(COALESCE(NEW.doc_type, ''))), '');
  IF v_doc_type IS NULL THEN
    v_doc_type := CASE
      WHEN NEW.reversal_of_key IS NOT NULL
        OR LOWER(COALESCE(NEW.source, '')) = 'reversal'
        THEN 'ST'
      WHEN LOWER(COALESCE(NEW.source, '')) IN ('ember_receipt', 'invoice')
        OR NEW.ember_receipt_id IS NOT NULL
        THEN 'RE'
      WHEN LOWER(COALESCE(NEW.source, '')) IN ('manual_clearing_diff', 'transfer', 'clearing')
        THEN 'UM'
      WHEN LOWER(COALESCE(NEW.source, '')) IN ('asset', 'depreciation', 'fin_assets', 'afa')
        THEN 'AB'
      WHEN LOWER(COALESCE(NEW.source, '')) IN ('bank_import', 'csv', 'paypal', 'dkb')
        THEN 'BK'
      ELSE 'MA'
    END;
    NEW.doc_type := v_doc_type;
  ELSE
    NEW.doc_type := v_doc_type;
  END IF;

  IF NEW.doc_number IS NOT NULL AND BTRIM(NEW.doc_number) <> '' THEN
    RETURN NEW;
  END IF;

  v_gjahr := EXTRACT(YEAR FROM COALESCE(NEW.posting_date, NEW.doc_date, CURRENT_DATE))::int;

  INSERT INTO public.doc_number_counters (doc_type, gjahr, last_number)
  VALUES (v_doc_type, v_gjahr, 1)
  ON CONFLICT (doc_type, gjahr) DO UPDATE
    SET last_number = public.doc_number_counters.last_number + 1
  RETURNING last_number INTO v_next_no;

  NEW.doc_number := v_doc_type || '-' || v_gjahr::text || '-' ||
    CASE
      WHEN LENGTH(v_next_no::text) < 4 THEN LPAD(v_next_no::text, 4, '0')
      ELSE v_next_no::text
    END;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_fin_documents_assign_doc_number ON public.fin_documents;
CREATE TRIGGER trg_fin_documents_assign_doc_number
  BEFORE INSERT ON public.fin_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.fin_documents_assign_doc_number();

-- -----------------------------------------------------------------------------
-- 2. fin_reverse_document: harter Guard gegen ST->ST & saubere Gegenbeleg-Metadaten
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fin_reverse_document(
    p_doc_id uuid,
    p_reversal_date date DEFAULT CURRENT_DATE
)
RETURNS uuid
LANGUAGE plpgsql
AS $function$
DECLARE
    v_orig fin_documents%ROWTYPE;
    v_rev_id uuid;
BEGIN
    SELECT * INTO v_orig FROM public.fin_documents WHERE id = p_doc_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Beleg % nicht gefunden.', p_doc_id;
    END IF;
    IF v_orig.status = 'reversed'
       OR v_orig.reversed_by_doc_id IS NOT NULL
       OR UPPER(COALESCE(v_orig.doc_type, '')) = 'ST'
       OR v_orig.reversal_of_key IS NOT NULL
       OR LOWER(COALESCE(v_orig.source, '')) = 'reversal' THEN
        RAISE EXCEPTION 'Beleg % wurde bereits storniert oder ist ein Stornobeleg (ST).', p_doc_id;
    END IF;

    INSERT INTO public.fin_documents (
        doc_date, posting_date, merchant_id, total_amount, status, doc_type, source,
        raw_hash, ember_receipt_id, document_key, document_version, reversal_of_key
    ) VALUES (
        COALESCE(p_reversal_date, CURRENT_DATE),
        COALESCE(p_reversal_date, CURRENT_DATE),
        v_orig.merchant_id,
        v_orig.total_amount,
        'reversed',
        'ST',
        v_orig.source,
        NULL,
        v_orig.ember_receipt_id,
        v_orig.document_key,
        v_orig.document_version,
        COALESCE(v_orig.document_idempotency_key, v_orig.id::text)
    ) RETURNING id INTO v_rev_id;

    INSERT INTO public.fin_document_items (
        document_id, line_no, account_id, amount, tax_amount, description, cost_object_id, accrual_months
    )
    SELECT
        v_rev_id, line_no, account_id, -amount, -COALESCE(tax_amount, 0),
        'STORNO: ' || COALESCE(description, ''),
        cost_object_id,
        COALESCE(accrual_months, 1)
    FROM public.fin_document_items
    WHERE document_id = p_doc_id;

    UPDATE public.fin_documents
    SET status = 'reversed', reversed_by_doc_id = v_rev_id
    WHERE id = p_doc_id;

    RETURN v_rev_id;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.fin_reverse_document(uuid, date) TO authenticated;

-- -----------------------------------------------------------------------------
-- 3. fin_reclassify_document: Guard gegen ST->ST, Gegenbeleg = ST ohne raw_hash/dms_ref,
--    Folgebeleg (reclass:<id>) behält Original-doc_type (z. B. BK, RE, MA, UM, AB).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fin_reclassify_document(
    p_orig_doc_id uuid,
    p_bank_amount numeric,
    p_items jsonb,
    p_notes text DEFAULT NULL,
    p_reversal_date date DEFAULT CURRENT_DATE
)
RETURNS uuid
LANGUAGE plpgsql
AS $function$
DECLARE
    v_orig fin_documents%ROWTYPE;
    v_rev_id uuid;
    v_new_id uuid;
    v_new_doc_type text;
    v_sum numeric;
    v_missing_account text;
    v_total numeric;
    v_has_dms_ref boolean;
BEGIN
    SELECT * INTO v_orig FROM public.fin_documents WHERE id = p_orig_doc_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Beleg % nicht gefunden.', p_orig_doc_id;
    END IF;
    IF v_orig.status = 'reversed'
       OR v_orig.reversed_by_doc_id IS NOT NULL
       OR UPPER(COALESCE(v_orig.doc_type, '')) = 'ST'
       OR v_orig.reversal_of_key IS NOT NULL
       OR LOWER(COALESCE(v_orig.source, '')) = 'reversal' THEN
        RAISE EXCEPTION 'Beleg % wurde bereits storniert oder ist ein Stornobeleg (ST).', p_orig_doc_id;
    END IF;

    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) < 2 THEN
        RAISE EXCEPTION 'Mindestens zwei Buchungszeilen erforderlich.';
    END IF;

    SELECT COALESCE(SUM(ROUND((elem->>'amount')::numeric, 2)), 0)
    INTO v_sum
    FROM jsonb_array_elements(p_items) AS elem;

    IF ABS(v_sum) > 0.005 THEN
        RAISE EXCEPTION 'Beleg ist nicht ausgeglichen (Differenz: %).', v_sum;
    END IF;

    SELECT elem->>'account_id'
    INTO v_missing_account
    FROM jsonb_array_elements(p_items) AS elem
    WHERE NULLIF(BTRIM(COALESCE(elem->>'account_id', '')), '') IS NULL
       OR NOT EXISTS (
           SELECT 1 FROM public.fin_accounts a WHERE a.id = (elem->>'account_id')
       )
    LIMIT 1;

    IF v_missing_account IS NOT NULL OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_items) AS elem
        WHERE NULLIF(BTRIM(COALESCE(elem->>'account_id', '')), '') IS NULL
    ) THEN
        RAISE EXCEPTION 'Zielkonto % existiert nicht im Kontenrahmen (fin_accounts).', COALESCE(v_missing_account, '(leer)');
    END IF;

    v_total := COALESCE(v_orig.total_amount, ROUND(ABS(COALESCE(p_bank_amount, 0)), 2));

    -- Ziel-doc_type für den umklassifizierten Folgebeleg bestimmen (niemals 'ST')
    v_new_doc_type := NULLIF(UPPER(BTRIM(COALESCE(v_orig.doc_type, ''))), '');
    IF v_new_doc_type IS NULL OR v_new_doc_type = 'ST' THEN
        v_new_doc_type := CASE
            WHEN LOWER(COALESCE(v_orig.source, '')) IN ('ember_receipt', 'invoice')
              OR v_orig.ember_receipt_id IS NOT NULL THEN 'RE'
            WHEN LOWER(COALESCE(v_orig.source, '')) IN ('manual_clearing_diff', 'transfer', 'clearing') THEN 'UM'
            WHEN LOWER(COALESCE(v_orig.source, '')) IN ('asset', 'depreciation', 'fin_assets', 'afa') THEN 'AB'
            WHEN LOWER(COALESCE(v_orig.source, '')) IN ('bank_import', 'csv', 'paypal', 'dkb') THEN 'BK'
            ELSE 'MA'
        END;
    END IF;

    -- Gegenbeleg (sauberer ST-Beleg ohne fremden Bank-raw_hash / dms_ref)
    INSERT INTO public.fin_documents (
        doc_date, posting_date, merchant_id, total_amount, status, doc_type, source,
        raw_hash, ember_receipt_id, reversal_of_key
    ) VALUES (
        COALESCE(p_reversal_date, CURRENT_DATE),
        COALESCE(p_reversal_date, CURRENT_DATE),
        v_orig.merchant_id,
        v_total,
        'reversed',
        'ST',
        v_orig.source,
        NULL,
        v_orig.ember_receipt_id,
        v_orig.id::text
    ) RETURNING id INTO v_rev_id;

    INSERT INTO public.fin_document_items (
        document_id, line_no, account_id, amount, tax_amount, description, cost_object_id, accrual_months
    )
    SELECT
        v_rev_id,
        line_no,
        account_id,
        -amount,
        -COALESCE(tax_amount, 0),
        'STORNO: ' || COALESCE(description, ''),
        cost_object_id,
        COALESCE(accrual_months, 1)
    FROM public.fin_document_items
    WHERE document_id = p_orig_doc_id;

    UPDATE public.fin_documents
    SET status = 'reversed', reversed_by_doc_id = v_rev_id
    WHERE id = p_orig_doc_id;

    -- Folgebeleg mit Original-doc_type und reclass:-Referenz
    INSERT INTO public.fin_documents (
        doc_date, posting_date, merchant_id, total_amount, status, doc_type, source,
        raw_hash, ember_receipt_id, notes
    ) VALUES (
        v_orig.doc_date,
        v_orig.posting_date,
        v_orig.merchant_id,
        ROUND(ABS(COALESCE(p_bank_amount, 0)), 2),
        'cleared',
        v_new_doc_type,
        v_orig.source,
        'reclass:' || p_orig_doc_id::text,
        v_orig.ember_receipt_id,
        NULLIF(BTRIM(COALESCE(p_notes, '')), '')
    ) RETURNING id INTO v_new_id;

    SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'fin_documents'
          AND column_name = 'dms_ref'
    ) INTO v_has_dms_ref;

    IF v_has_dms_ref THEN
        EXECUTE 'UPDATE public.fin_documents d SET dms_ref = o.dms_ref FROM public.fin_documents o WHERE d.id = $1 AND o.id = $2 AND o.dms_ref IS NOT NULL'
        USING v_new_id, p_orig_doc_id;
    END IF;

    INSERT INTO public.fin_document_items (
        document_id, line_no, account_id, amount, tax_amount, description, cost_object_id, accrual_months
    )
    SELECT
        v_new_id,
        ord::int,
        elem->>'account_id',
        ROUND((elem->>'amount')::numeric, 2),
        0,
        COALESCE(elem->>'description', ''),
        NULLIF(BTRIM(COALESCE(elem->>'cost_object_id', '')), '')::uuid,
        GREATEST(1, COALESCE(NULLIF(BTRIM(COALESCE(elem->>'accrual_months', '')), '')::int, 1))
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(elem, ord);

    IF v_orig.source = 'ember_receipt' AND to_regclass('public.fin_receipt_lines') IS NOT NULL THEN
        EXECUTE 'UPDATE public.fin_receipt_lines SET document_id = $1 WHERE document_id = $2'
        USING v_new_id, p_orig_doc_id;
    END IF;

    RETURN v_new_id;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.fin_reclassify_document(uuid, numeric, jsonb, text, date) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4. fin_sync_ember_versioned_document: ST-Belege niemals als v_prev stornieren
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fin_sync_ember_versioned_document(
    p_document_key text,
    p_document_version int,
    p_document_idempotency_key text,
    p_doc_date date,
    p_posting_date date,
    p_merchant_id uuid,
    p_total_amount numeric,
    p_items jsonb,
    p_dms_ref jsonb DEFAULT NULL,
    p_prev_doc_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_existing_id uuid;
    v_prev fin_documents%ROWTYPE;
    v_prev_found boolean := false;
    v_rev_id uuid;
    v_new_id uuid;
    v_sum numeric;
    v_dms jsonb;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Nicht authentifiziert.';
    END IF;
    IF COALESCE(BTRIM(p_document_key), '') = '' OR COALESCE(BTRIM(p_document_idempotency_key), '') = '' THEN
        RAISE EXCEPTION 'document_key und document_idempotency_key sind erforderlich.';
    END IF;
    IF p_document_version IS NULL OR p_document_version < 1 THEN
        RAISE EXCEPTION 'document_version muss >= 1 sein.';
    END IF;

    SELECT id INTO v_existing_id
    FROM public.fin_documents
    WHERE user_id = v_uid
      AND (document_idempotency_key = p_document_idempotency_key OR raw_hash = p_document_idempotency_key)
    LIMIT 1;

    IF v_existing_id IS NOT NULL THEN
        IF p_dms_ref IS NOT NULL THEN
            UPDATE public.fin_documents
            SET dms_ref = COALESCE(dms_ref, p_dms_ref)
            WHERE id = v_existing_id AND user_id = v_uid;
        END IF;
        RETURN v_existing_id;
    END IF;

    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) < 2 THEN
        RAISE EXCEPTION 'Mindestens zwei Buchungszeilen erforderlich.';
    END IF;

    SELECT COALESCE(SUM(ROUND((elem->>'amount')::numeric, 2)), 0)
    INTO v_sum
    FROM jsonb_array_elements(p_items) AS elem;

    IF ABS(v_sum) > 0.005 THEN
        RAISE EXCEPTION 'Beleg ist nicht ausgeglichen (Differenz: %).', v_sum;
    END IF;

    SELECT * INTO v_prev
    FROM public.fin_documents
    WHERE user_id = v_uid
      AND status <> 'reversed'
      AND reversed_by_doc_id IS NULL
      AND UPPER(COALESCE(doc_type, '')) <> 'ST'
      AND reversal_of_key IS NULL
      AND LOWER(COALESCE(source, '')) <> 'reversal'
      AND (
          document_key = p_document_key
          OR raw_hash = p_document_key
          OR (p_prev_doc_id IS NOT NULL AND id = p_prev_doc_id)
      )
    ORDER BY COALESCE(document_version, 1) DESC, created_at DESC
    LIMIT 1
    FOR UPDATE;

    v_prev_found := FOUND;
    v_dms := COALESCE(p_dms_ref, CASE WHEN v_prev_found THEN v_prev.dms_ref ELSE NULL END);

    IF v_prev_found THEN
        INSERT INTO public.fin_documents (
            doc_date, posting_date, merchant_id, total_amount, status, doc_type, source,
            raw_hash, ember_receipt_id, document_key, document_version, reversal_of_key
        ) VALUES (
            CURRENT_DATE,
            CURRENT_DATE,
            v_prev.merchant_id,
            v_prev.total_amount,
            'reversed',
            'ST',
            v_prev.source,
            NULL,
            v_prev.ember_receipt_id,
            p_document_key,
            COALESCE(v_prev.document_version, 1),
            COALESCE(v_prev.document_idempotency_key, v_prev.raw_hash, v_prev.id::text)
        ) RETURNING id INTO v_rev_id;

        INSERT INTO public.fin_document_items (
            document_id, line_no, account_id, amount, tax_amount, description, cost_object_id, accrual_months, line_idempotency_key
        )
        SELECT
            v_rev_id,
            line_no,
            account_id,
            -amount,
            -COALESCE(tax_amount, 0),
            'STORNO (v' || COALESCE(v_prev.document_version, 1)::text || ' -> v' || p_document_version::text || '): ' || COALESCE(description, ''),
            cost_object_id,
            COALESCE(accrual_months, 1),
            CASE
                WHEN line_idempotency_key IS NOT NULL THEN 'rev:' || line_idempotency_key
                ELSE NULL
            END
        FROM public.fin_document_items
        WHERE document_id = v_prev.id;

        UPDATE public.fin_documents
        SET status = 'reversed',
            reversed_by_doc_id = v_rev_id,
            superseded_by_version = p_document_version,
            document_key = COALESCE(document_key, p_document_key),
            document_version = COALESCE(document_version, 1)
        WHERE id = v_prev.id;
    END IF;

    INSERT INTO public.fin_documents (
        doc_date, posting_date, merchant_id, total_amount, status, doc_type, source, raw_hash,
        document_key, document_version, document_idempotency_key, dms_ref
    ) VALUES (
        p_doc_date,
        COALESCE(p_posting_date, p_doc_date),
        p_merchant_id,
        ROUND(ABS(p_total_amount), 2),
        'open',
        'RE',
        'ember_receipt',
        p_document_idempotency_key,
        p_document_key,
        p_document_version,
        p_document_idempotency_key,
        v_dms
    ) RETURNING id INTO v_new_id;

    INSERT INTO public.fin_document_items (
        document_id, line_no, account_id, amount, tax_amount, description, cost_object_id, accrual_months, line_idempotency_key
    )
    SELECT
        v_new_id,
        ord::int,
        elem->>'account_id',
        ROUND((elem->>'amount')::numeric, 2),
        0,
        COALESCE(elem->>'description', ''),
        NULLIF(BTRIM(COALESCE(elem->>'cost_object_id', '')), '')::uuid,
        GREATEST(1, COALESCE(NULLIF(BTRIM(COALESCE(elem->>'accrual_months', '')), '')::int, 1)),
        NULLIF(BTRIM(COALESCE(elem->>'line_idempotency_key', '')), '')
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(elem, ord);

    IF v_prev_found AND to_regclass('public.fin_receipt_lines') IS NOT NULL THEN
        EXECUTE 'UPDATE public.fin_receipt_lines SET document_id = $1 WHERE document_id = $2'
        USING v_new_id, v_prev.id;
    END IF;

    RETURN v_new_id;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.fin_sync_ember_versioned_document(text, int, text, date, date, uuid, numeric, jsonb, jsonb, uuid) TO authenticated;

-- -----------------------------------------------------------------------------
-- Optional (erst NACH der Bestandsdaten-Bereinigung aktivieren!):
-- Verhindert auf Tabellenebene, dass jemals ein ST-Beleg selbst weiter-storniert wird.
-- -----------------------------------------------------------------------------
/*
ALTER TABLE public.fin_documents
  ADD CONSTRAINT fin_documents_no_st_reversal_chk
  CHECK (
    NOT (
      UPPER(COALESCE(doc_type, '')) = 'ST'
      AND reversed_by_doc_id IS NOT NULL
    )
  );
*/

NOTIFY pgrst, 'reload schema';

COMMIT;
