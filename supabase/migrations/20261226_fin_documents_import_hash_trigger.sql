-- =====================================================================
-- Performance-Optimierung: import_hash atomar beim INSERT synchronisieren
-- Ausführung: Im Supabase SQL-Editor vollständig einfügen und ausführen ("Run").
-- Vollständig idempotent (kann gefahrlos mehrfach ausgeführt werden).
--
-- Hintergrund:
-- Beim CSV-Import (`source = 'bank_import'`) übergibt der Client den
-- deterministischen SHA-256-Hash bereits als `p_raw_hash` an `fin_post_document`.
-- Dieser BEFORE INSERT-Trigger übernimmt `NEW.raw_hash` atomar in
-- `NEW.import_hash`, sodass der bisherige separate HTTP-UPDATE-Roundtrip
-- ("Import-Hash setzen") nach jeder einzelnen Buchung entfällt.
-- Gleichzeitig wird der Partial Unique Index `fin_documents_user_import_hash_uidx`
-- direkt innerhalb derselben INSERT-Transaktion geprüft.
-- Die bestehende RPC `fin_post_document` muss dafür nicht verändert werden.
-- =====================================================================

CREATE OR REPLACE FUNCTION public.fin_documents_sync_import_hash()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.import_hash IS NULL
     AND NEW.source = 'bank_import'
     AND NEW.raw_hash IS NOT NULL
     AND NEW.raw_hash ~ '^[0-9a-f]{64}$' THEN
    NEW.import_hash := NEW.raw_hash;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_fin_documents_sync_import_hash ON public.fin_documents;
CREATE TRIGGER trg_fin_documents_sync_import_hash
  BEFORE INSERT ON public.fin_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.fin_documents_sync_import_hash();

-- PostgREST-Schema-Cache aktualisieren
NOTIFY pgrst, 'reload schema';
