-- =====================================================================
-- Idempotenter CSV-Import: import_hash & Partial Unique Index (user_id, import_hash)
-- Ausführung: Im Supabase SQL-Editor vollständig einfügen und ausführen ("Run").
-- Vollständig idempotent (kann gefahrlos mehrfach ausgeführt werden).
-- Rückwärtskompatibel: Bestehende Datensätze ohne import_hash (z. B. manuelle Buchungen
-- oder Altimporte) bleiben unberührt und werden vom Partial Index nicht blockiert.
-- =====================================================================

-- 1. Neue Spalte import_hash auf fin_documents (falls nicht vorhanden)
ALTER TABLE public.fin_documents
  ADD COLUMN IF NOT EXISTS import_hash text;

COMMENT ON COLUMN public.fin_documents.import_hash IS
  'Deterministischer SHA-256-Fingerabdruck aus CSV-Kernfeldern (DKB: baseKey|occ:N, PayPal: paypal|transaktionscode) für DB-seitige Import-Idempotenz.';

-- 2. Partial Unique Index auf (user_id, import_hash)
--    WHERE import_hash IS NOT NULL stellt sicher, dass manuelle Belege ohne CSV-Hash
--    beliebig viele NULL-Werte haben dürfen.
CREATE UNIQUE INDEX IF NOT EXISTS fin_documents_user_import_hash_uidx
  ON public.fin_documents (user_id, import_hash)
  WHERE import_hash IS NOT NULL;

-- 3. Optionales Backfill für bestehende Bank-Import-Belege, deren raw_hash bereits
--    ein 64-stelliger SHA-256-Hex-String ist (nur falls gewünscht – standardmäßig sicher
--    durch NOT EXISTS / ON CONFLICT DO NOTHING geschützt).
--    Auskommentiert belassen, damit Altbelege ohne explizite Freigabe unverändert bleiben:
-- UPDATE public.fin_documents
-- SET import_hash = raw_hash
-- WHERE import_hash IS NULL
--   AND source = 'bank_import'
--   AND raw_hash ~ '^[0-9a-f]{64}$';

-- PostgREST-Schema-Cache aktualisieren, damit die neue Spalte sofort über die API sichtbar ist
NOTIFY pgrst, 'reload schema';
