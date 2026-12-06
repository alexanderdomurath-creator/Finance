-- Atomare Reklassifizierung / Split-Buchung (Storno + Neubuchung + Notiz + CO-Kontierung + Bon-Zeilen)
-- in einer einzigen Datenbank-Transaktion mit FOR UPDATE-Zeilensperre.
-- Im Supabase SQL-Editor ausführen. Idempotent.
-- Setzt fin_documents, fin_document_items, supabase/doc-notes.sql und supabase/co-cost-objects.sql voraus.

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
BEGIN
    -- 1. Ursprungsbeleg sperren, um parallele Doppel-Stornos / Race Conditions auszuschließen
    SELECT * INTO v_orig FROM fin_documents WHERE id = p_orig_doc_id FOR UPDATE;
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

    -- 3. Stornobeleg anlegen und Ursprungsbeleg auf reversed setzen
    INSERT INTO fin_documents (
        doc_date, posting_date, merchant_id, total_amount, status, source, ember_receipt_id
    ) VALUES (
        p_reversal_date, p_reversal_date, v_orig.merchant_id, v_orig.total_amount, 'reversed', v_orig.source, v_orig.ember_receipt_id
    ) RETURNING id INTO v_rev_id;

    INSERT INTO fin_document_items (document_id, line_no, account_id, amount, tax_amount, description)
    SELECT v_rev_id, line_no, account_id, -amount, -tax_amount, 'STORNO: ' || COALESCE(description, '')
    FROM fin_document_items
    WHERE document_id = p_orig_doc_id;

    UPDATE fin_documents
    SET status = 'reversed', reversed_by_doc_id = v_rev_id
    WHERE id = p_orig_doc_id;

    -- 4. Neuen Beleg inkl. optionaler Belegnotiz anlegen
    INSERT INTO fin_documents (
        doc_date, posting_date, merchant_id, total_amount, status, source, raw_hash, ember_receipt_id, notes
    ) VALUES (
        v_orig.doc_date,
        v_orig.posting_date,
        v_orig.merchant_id,
        ROUND(ABS(p_bank_amount), 2),
        'cleared',
        v_orig.source,
        'reclass:' || p_orig_doc_id::text,
        v_orig.ember_receipt_id,
        NULLIF(BTRIM(COALESCE(p_notes, '')), '')
    ) RETURNING id INTO v_new_id;

    -- 5. Neue Positionen inkl. optionaler CO-Kontierung (cost_object_id, accrual_months) anlegen
    INSERT INTO fin_document_items (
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

    -- 6. Kassenbon-Positionen (Amber/Ember) atomar auf den neuen Beleg umhängen, falls Tabelle vorhanden
    IF v_orig.source = 'ember_receipt' AND to_regclass('public.fin_receipt_lines') IS NOT NULL THEN
        EXECUTE 'UPDATE public.fin_receipt_lines SET document_id = $1 WHERE document_id = $2'
        USING v_new_id, p_orig_doc_id;
    END IF;

    RETURN v_new_id;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.fin_reclassify_document(uuid, numeric, jsonb, text, date) TO authenticated;

NOTIFY pgrst, 'reload schema';
