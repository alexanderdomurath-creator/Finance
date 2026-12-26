-- =====================================================================
-- Härtung von public.fin_reclassify_document
-- Behält die bestehende 5-Parameter-Signatur (keine Breaking Changes).
-- Verhindert 400-Fehler durch:
--   - NULL in v_orig.total_amount auf der Storno-Zeile (Fallback auf ABS(p_bank_amount))
--   - Optionale Spalte dms_ref (wird nur kopiert, falls sie in fin_documents existiert)
--   - Klare Fehlermeldungen für fehlende Konten (account_id) in fin_accounts
-- Idempotent im Supabase SQL-Editor ausführen.
-- =====================================================================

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
    v_sum numeric;
    v_missing_account text;
    v_total numeric;
    v_has_dms_ref boolean;
BEGIN
    -- 1. Ursprungsbeleg sperren (verhindert parallele Doppel-Stornos)
    SELECT * INTO v_orig FROM public.fin_documents WHERE id = p_orig_doc_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Beleg % nicht gefunden.', p_orig_doc_id;
    END IF;
    IF v_orig.status = 'reversed' OR v_orig.reversed_by_doc_id IS NOT NULL THEN
        RAISE EXCEPTION 'Beleg % wurde bereits storniert.', p_orig_doc_id;
    END IF;

    -- 2. Buchungszeilen prüfen (mindestens 2 Zeilen, Soll = Haben)
    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) < 2 THEN
        RAISE EXCEPTION 'Mindestens zwei Buchungszeilen erforderlich.';
    END IF;

    SELECT COALESCE(SUM(ROUND((elem->>'amount')::numeric, 2)), 0)
    INTO v_sum
    FROM jsonb_array_elements(p_items) AS elem;

    IF ABS(v_sum) > 0.005 THEN
        RAISE EXCEPTION 'Beleg ist nicht ausgeglichen (Differenz: %).', v_sum;
    END IF;

    -- 3. Konten prüfen, um verständliche Fehler statt kryptischem FK-400 zu liefern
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

    -- 4. Stornobeleg anlegen und Ursprungsbeleg auf reversed setzen
    INSERT INTO public.fin_documents (
        doc_date, posting_date, merchant_id, total_amount, status, source, ember_receipt_id
    ) VALUES (
        COALESCE(p_reversal_date, CURRENT_DATE),
        COALESCE(p_reversal_date, CURRENT_DATE),
        v_orig.merchant_id,
        v_total,
        'reversed',
        v_orig.source,
        v_orig.ember_receipt_id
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

    -- 5. Neuen Beleg anlegen (dms_ref optional übernehmen, falls Spalte existiert)
    INSERT INTO public.fin_documents (
        doc_date, posting_date, merchant_id, total_amount, status, source, raw_hash, ember_receipt_id, notes
    ) VALUES (
        v_orig.doc_date,
        v_orig.posting_date,
        v_orig.merchant_id,
        ROUND(ABS(COALESCE(p_bank_amount, 0)), 2),
        'cleared',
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

    -- 6. Neue Positionen inkl. optionaler CO-Kontierung anlegen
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

    -- 7. Kassenbon-Positionen (Amber/Ember) umhängen, falls vorhanden
    IF v_orig.source = 'ember_receipt' AND to_regclass('public.fin_receipt_lines') IS NOT NULL THEN
        EXECUTE 'UPDATE public.fin_receipt_lines SET document_id = $1 WHERE document_id = $2'
        USING v_new_id, p_orig_doc_id;
    END IF;

    RETURN v_new_id;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.fin_reclassify_document(uuid, numeric, jsonb, text, date) TO authenticated;

NOTIFY pgrst, 'reload schema';
