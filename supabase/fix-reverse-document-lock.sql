-- Verhindert parallele Doppel-Stornos (Race Condition) auf demselben Beleg,
-- indem die Zeile mit SELECT ... FOR UPDATE gesperrt wird, bevor Status & Storno geprüft werden.
-- Einmalig im Supabase SQL-Editor ausführen.

CREATE OR REPLACE FUNCTION public.fin_reverse_document(p_doc_id uuid, p_reversal_date date DEFAULT CURRENT_DATE)
 RETURNS uuid
 LANGUAGE plpgsql
AS $function$
DECLARE
    v_orig fin_documents%ROWTYPE;
    v_rev_id UUID;
BEGIN
    SELECT * INTO v_orig FROM fin_documents WHERE id = p_doc_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Beleg % nicht gefunden.', p_doc_id;
    END IF;
    IF v_orig.status = 'reversed' OR v_orig.reversed_by_doc_id IS NOT NULL THEN
        RAISE EXCEPTION 'Beleg % wurde bereits storniert.', p_doc_id;
    END IF;

    INSERT INTO fin_documents (
        doc_date, posting_date, merchant_id, total_amount, status, source, ember_receipt_id
    ) VALUES (
        p_reversal_date, p_reversal_date, v_orig.merchant_id, v_orig.total_amount, 'reversed', v_orig.source, v_orig.ember_receipt_id
    ) RETURNING id INTO v_rev_id;

    INSERT INTO fin_document_items (document_id, line_no, account_id, amount, tax_amount, description)
    SELECT v_rev_id, line_no, account_id, -amount, -tax_amount, 'STORNO: ' || COALESCE(description, '')
    FROM fin_document_items WHERE document_id = p_doc_id;

    UPDATE fin_documents
    SET status = 'reversed', reversed_by_doc_id = v_rev_id
    WHERE id = p_doc_id;

    RETURN v_rev_id;
END;
$function$;
