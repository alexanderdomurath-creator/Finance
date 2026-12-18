-- Clearing-Verknüpfungen (1:1 und n:1 Sammelausgleich) für Verrechnungsposten (insb. 1900 Ember Clearing)
-- Idempotent im Supabase SQL-Editor ausführen. Setzt fin_documents voraus.

-- 1. Status 'partially_cleared' auf fin_documents zulassen (falls CHECK-Constraint existiert)
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.fin_documents'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ~* '\mstatus\M'
  LOOP
    EXECUTE format('ALTER TABLE public.fin_documents DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
  ALTER TABLE public.fin_documents
    ADD CONSTRAINT fin_documents_status_check
    CHECK (status IN ('open', 'partially_cleared', 'cleared', 'reversed'));
EXCEPTION
  WHEN undefined_table THEN NULL;
END $$;

-- 2. Verknüpfungstabelle fin_clearing_links
CREATE TABLE IF NOT EXISTS public.fin_clearing_links (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users ON DELETE CASCADE,
  clearing_group_id    uuid NOT NULL DEFAULT gen_random_uuid(),
  open_document_id     uuid NOT NULL REFERENCES public.fin_documents(id) ON DELETE CASCADE,
  clearing_document_id uuid NOT NULL REFERENCES public.fin_documents(id) ON DELETE CASCADE,
  account_id           text NOT NULL DEFAULT '1900',
  cleared_amount       numeric(14,2) NOT NULL CHECK (cleared_amount > 0),
  difference_amount    numeric(14,2) NOT NULL DEFAULT 0,
  difference_account_id text,
  clearing_date        date NOT NULL,
  match_source         text NOT NULL DEFAULT 'manual',
  note                 text,
  is_reversed          boolean NOT NULL DEFAULT false,
  reversed_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS fin_clearing_links_open_idx
  ON public.fin_clearing_links (user_id, open_document_id, is_reversed);

CREATE INDEX IF NOT EXISTS fin_clearing_links_clearing_idx
  ON public.fin_clearing_links (user_id, clearing_document_id, is_reversed);

CREATE INDEX IF NOT EXISTS fin_clearing_links_group_idx
  ON public.fin_clearing_links (user_id, clearing_group_id, is_reversed);

ALTER TABLE public.fin_clearing_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON public.fin_clearing_links;
CREATE POLICY own_rows ON public.fin_clearing_links FOR ALL TO authenticated
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fin_clearing_links TO authenticated;

NOTIFY pgrst, 'reload schema';
