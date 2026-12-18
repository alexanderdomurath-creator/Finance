-- =====================================================================
-- Idempotenz-Keys, Versionierung & atomares Storno-Neu für Ember-Belege
-- Idempotent im Supabase SQL-Editor ausführen.
-- Setzt fin_documents, fin_document_items sowie co-cost-objects.sql / dms-receipts.sql voraus.
-- =====================================================================

-- 1. Versions- und Idempotenz-Spalten auf fin_documents (abwärtskompatibel für Altbelege)
ALTER TABLE public.fin_documents
  ADD COLUMN IF NOT EXISTS document_key text,
  ADD COLUMN IF NOT EXISTS document_version int,
  ADD COLUMN IF NOT EXISTS document_idempotency_key text,
  ADD COLUMN IF NOT EXISTS superseded_by_version int,
  ADD COLUMN IF NOT EXISTS reversal_of_key text;

CREATE UNIQUE INDEX IF NOT EXISTS fin_documents_user_idemp_uidx
  ON public.fin_documents (user_id, document_idempotency_key)
  WHERE document_idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS fin_documents_user_dockey_idx
  ON public.fin_documents (user_id, document_key, document_version)
  WHERE document_key IS NOT NULL;

-- 2. Deterministische Zeilen-Idempotenz auf fin_document_items
ALTER TABLE public.fin_document_items
  ADD COLUMN IF NOT EXISTS line_idempotency_key text;

CREATE UNIQUE INDEX IF NOT EXISTS fin_doc_items_doc_line_idemp_uidx
  ON public.fin_document_items (document_id, line_idempotency_key)
  WHERE line_idempotency_key IS NOT NULL;

-- 3. fin_reverse_document um cost_object_id & accrual_months erweitern (exakte Gegenbuchung)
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
    SELECT * INTO v_orig FROM fin_documents WHERE id = p_doc_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Beleg % nicht gefunden.', p_doc_id;
    END IF;
    IF v_orig.status = 'reversed' OR v_orig.reversed_by_doc_id IS NOT NULL THEN
        RAISE EXCEPTION 'Beleg % wurde bereits storniert.', p_doc_id;
    END IF;

    INSERT INTO fin_documents (
        doc_date, posting_date, merchant_id, total_amount, status, source, ember_receipt_id,
        document_key, document_version, reversal_of_key
    ) VALUES (
        p_reversal_date, p_reversal_date, v_orig.merchant_id, v_orig.total_amount, 'reversed', v_orig.source, v_orig.ember_receipt_id,
        v_orig.document_key, v_orig.document_version, v_orig.document_idempotency_key
    ) RETURNING id INTO v_rev_id;

    INSERT INTO fin_document_items (
        document_id, line_no, account_id, amount, tax_amount, description, cost_object_id, accrual_months
    )
    SELECT
        v_rev_id, line_no, account_id, -amount, -tax_amount,
        'STORNO: ' || COALESCE(description, ''),
        cost_object_id,
        COALESCE(accrual_months, 1)
    FROM fin_document_items
    WHERE document_id = p_doc_id;

    UPDATE fin_documents
    SET status = 'reversed', reversed_by_doc_id = v_rev_id
    WHERE id = p_doc_id;

    RETURN v_rev_id;
END;
$function$;

-- 4. Atomare Versions- & Storno-RPC für Ember-Bons
--    - Identischer document_idempotency_key -> strikt No-Op (gibt vorhandene Beleg-ID zurück)
--    - Neue document_version für bekannten document_key -> atomare Gegenbuchung auf vN + Neuanlage vN+1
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

    -- 1. Striktes Idempotenz-Check: gleicher document_idempotency_key (oder raw_hash) -> No-Op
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

    -- 2. Split-Zeilen prüfen (mindestens 2 Zeilen, Soll = Haben)
    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) < 2 THEN
        RAISE EXCEPTION 'Mindestens zwei Buchungszeilen erforderlich.';
    END IF;

    SELECT COALESCE(SUM(ROUND((elem->>'amount')::numeric, 2)), 0)
    INTO v_sum
    FROM jsonb_array_elements(p_items) AS elem;

    IF ABS(v_sum) > 0.005 THEN
        RAISE EXCEPTION 'Beleg ist nicht ausgeglichen (Differenz: %).', v_sum;
    END IF;

    -- 3. Aktive Vorversion zum document_key (oder explizite p_prev_doc_id / legacy raw_hash) sperren & stornieren
    SELECT * INTO v_prev
    FROM public.fin_documents
    WHERE user_id = v_uid
      AND status <> 'reversed'
      AND reversed_by_doc_id IS NULL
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
            doc_date, posting_date, merchant_id, total_amount, status, source, ember_receipt_id,
            document_key, document_version, reversal_of_key
        ) VALUES (
            CURRENT_DATE,
            CURRENT_DATE,
            v_prev.merchant_id,
            v_prev.total_amount,
            'reversed',
            v_prev.source,
            v_prev.ember_receipt_id,
            p_document_key,
            COALESCE(v_prev.document_version, 1),
            COALESCE(v_prev.document_idempotency_key, v_prev.raw_hash)
        ) RETURNING id INTO v_rev_id;

        INSERT INTO public.fin_document_items (
            document_id, line_no, account_id, amount, tax_amount, description, cost_object_id, accrual_months, line_idempotency_key
        )
        SELECT
            v_rev_id,
            line_no,
            account_id,
            -amount,
            -tax_amount,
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

    -- 4. Neue Version anlegen
    INSERT INTO public.fin_documents (
        doc_date, posting_date, merchant_id, total_amount, status, source, raw_hash,
        document_key, document_version, document_idempotency_key, dms_ref
    ) VALUES (
        p_doc_date,
        COALESCE(p_posting_date, p_doc_date),
        p_merchant_id,
        ROUND(ABS(p_total_amount), 2),
        'open',
        'ember_receipt',
        p_document_idempotency_key,
        p_document_key,
        p_document_version,
        p_document_idempotency_key,
        v_dms
    ) RETURNING id INTO v_new_id;

    -- 5. Neue Split-Zeilen inkl. line_idempotency_key & CO-Kontierung anlegen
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

    -- 6. Kassenbon-Einzelzeilen auf die neue Version umhängen, falls vorhanden
    IF v_prev_found AND to_regclass('public.fin_receipt_lines') IS NOT NULL THEN
        EXECUTE 'UPDATE public.fin_receipt_lines SET document_id = $1 WHERE document_id = $2'
        USING v_new_id, v_prev.id;
    END IF;

    RETURN v_new_id;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.fin_reverse_document(uuid, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fin_sync_ember_versioned_document(text, int, text, date, date, uuid, numeric, jsonb, jsonb, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
