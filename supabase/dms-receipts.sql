-- =====================================================================
-- BL-07: DMS-Anbindung für Originalbelege (Shared: ember & Stash)
-- Idempotent im Supabase SQL-Editor ausführen.
-- Setzt fin_documents (Hauptbuch-Schema) und Supabase Storage voraus.
-- =====================================================================

-- 1. Metadaten-Spalte für DMS-Referenz auf fin_documents (kompaktes JSON, keine Binärdaten)
ALTER TABLE public.fin_documents
  ADD COLUMN IF NOT EXISTS dms_ref jsonb;

-- 2. Privater Storage Bucket für Originalbelege (Fotos & PDFs, max. 15 MB je Datei)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'dms-receipts',
  'dms-receipts',
  false,
  15728640,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']
)
ON CONFLICT (id) DO NOTHING;

-- 3. Strikte RLS-Policies auf storage.objects:
--    Pfadkonvention: <auth.uid()>/<yyyy>/<mm>/<docId>.<ext>
--    Nur der jeweilige authentifizierte Nutzer darf eigene Dateien lesen/schreiben/löschen.
DROP POLICY IF EXISTS "dms_receipts_select_own" ON storage.objects;
CREATE POLICY "dms_receipts_select_own"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'dms-receipts'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "dms_receipts_insert_own" ON storage.objects;
CREATE POLICY "dms_receipts_insert_own"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'dms-receipts'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "dms_receipts_update_own" ON storage.objects;
CREATE POLICY "dms_receipts_update_own"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'dms-receipts'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'dms-receipts'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "dms_receipts_delete_own" ON storage.objects;
CREATE POLICY "dms_receipts_delete_own"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'dms-receipts'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- 4. Atomare Reklassifizierung (fin_reclassify_document) um dms_ref-Mitnahme erweitern
--    (nur falls die Funktion bereits existiert; sonst reclassify-document.sql zuerst ausführen)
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
    SELECT * INTO v_orig FROM fin_documents WHERE id = p_orig_doc_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Beleg % nicht gefunden.', p_orig_doc_id;
    END IF;
    IF v_orig.status = 'reversed' OR v_orig.reversed_by_doc_id IS NOT NULL THEN
        RAISE EXCEPTION 'Beleg % wurde bereits storniert.', p_orig_doc_id;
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

    INSERT INTO fin_documents (
        doc_date, posting_date, merchant_id, total_amount, status, source, raw_hash, ember_receipt_id, notes, dms_ref
    ) VALUES (
        v_orig.doc_date,
        v_orig.posting_date,
        v_orig.merchant_id,
        ROUND(ABS(p_bank_amount), 2),
        'cleared',
        v_orig.source,
        'reclass:' || p_orig_doc_id::text,
        v_orig.ember_receipt_id,
        NULLIF(BTRIM(COALESCE(p_notes, '')), ''),
        v_orig.dms_ref
    ) RETURNING id INTO v_new_id;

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

    IF v_orig.source = 'ember_receipt' AND to_regclass('public.fin_receipt_lines') IS NOT NULL THEN
        EXECUTE 'UPDATE public.fin_receipt_lines SET document_id = $1 WHERE document_id = $2'
        USING v_new_id, p_orig_doc_id;
    END IF;

    RETURN v_new_id;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.fin_reclassify_document(uuid, numeric, jsonb, text, date) TO authenticated;

NOTIFY pgrst, 'reload schema';
