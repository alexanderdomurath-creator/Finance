-- =====================================================================
-- Beleg-Verknüpfung (n:m, bidirektional) & Audit-Zeitstempel
-- Analog zu AUGBL / ZUONR in SAP FI für manuelle Ausgleichs-/Korrekturbuchungen.
-- Idempotent im Supabase SQL-Editor ausführen. Setzt fin_documents voraus.
-- =====================================================================

-- 1. Optionaler updated_at-Zeitstempel auf fin_documents (Audit-Metadaten)
ALTER TABLE public.fin_documents
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;

UPDATE public.fin_documents
  SET updated_at = created_at
  WHERE updated_at IS NULL;

CREATE OR REPLACE FUNCTION public.fin_documents_touch_updated_at()
RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS fin_documents_set_updated_at ON public.fin_documents;
CREATE TRIGGER fin_documents_set_updated_at
  BEFORE UPDATE ON public.fin_documents
  FOR EACH ROW EXECUTE FUNCTION public.fin_documents_touch_updated_at();

-- 2. n:m-Belegverknüpfungen (bidirektional abfragbar)
CREATE TABLE IF NOT EXISTS public.document_links (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users ON DELETE CASCADE,
  source_doc_id uuid NOT NULL REFERENCES public.fin_documents(id) ON DELETE CASCADE,
  target_doc_id uuid NOT NULL REFERENCES public.fin_documents(id) ON DELETE CASCADE,
  link_type     text NOT NULL DEFAULT 'reference'
                  CHECK (link_type IN ('clearing', 'reference', 'adjustment')),
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (source_doc_id <> target_doc_id)
);

-- Doppelte Verknüpfungen (egal in welcher Richtung) pro Nutzer verhindern
CREATE UNIQUE INDEX IF NOT EXISTS document_links_pair_uidx
  ON public.document_links (user_id, LEAST(source_doc_id, target_doc_id), GREATEST(source_doc_id, target_doc_id));

CREATE INDEX IF NOT EXISTS document_links_source_idx
  ON public.document_links (user_id, source_doc_id);

CREATE INDEX IF NOT EXISTS document_links_target_idx
  ON public.document_links (user_id, target_doc_id);

ALTER TABLE public.document_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON public.document_links;
CREATE POLICY own_rows ON public.document_links FOR ALL TO authenticated
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.document_links TO authenticated;

NOTIFY pgrst, 'reload schema';