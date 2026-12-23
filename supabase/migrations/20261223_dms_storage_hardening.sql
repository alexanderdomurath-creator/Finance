-- =====================================================================
-- DMS Storage Hardening & Idempotenz für Eingangsrechnungen (Stash)
-- Idempotent im Supabase SQL-Editor ausführen.
-- Bucket 'dms-receipts' ist privat; Client-Zugriff erfolgt über Signed URLs.
-- Keine ungeschützte DELETE-Policy für den Client (Auditierbarkeit).
-- =====================================================================

-- 1. Optionales file_hash-Feld auf fin_invoices für schnelle Duplikat-/Idempotenz-Prüfung
ALTER TABLE public.fin_invoices
  ADD COLUMN IF NOT EXISTS file_hash text;

CREATE INDEX IF NOT EXISTS fin_invoices_user_file_hash_idx
  ON public.fin_invoices (user_id, file_hash)
  WHERE file_hash IS NOT NULL AND clearing_status <> 'reversed';

-- 2. Privater Storage-Bucket (falls noch nicht angelegt)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'dms-receipts',
  'dms-receipts',
  false,
  15728640,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']
)
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 3. RLS-Policies auf storage.objects: nur eigenes Prefix <auth.uid()>/...
--    Erlaubt: SELECT, INSERT, UPDATE. Kein Client-DELETE.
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

NOTIFY pgrst, 'reload schema';
