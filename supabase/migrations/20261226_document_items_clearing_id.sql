-- Revisionssicherer Postenausgleich auf Positionsebene (analog SAP AUGBL / AUGDT)
-- Erweitert public.fin_document_items um optionale Felder clearing_id und cleared_at.
-- Idempotent im Supabase SQL-Editor ausführen. Setzt public.fin_document_items voraus.

ALTER TABLE public.fin_document_items
  ADD COLUMN IF NOT EXISTS clearing_id uuid;

ALTER TABLE public.fin_document_items
  ADD COLUMN IF NOT EXISTS cleared_at timestamptz;

CREATE INDEX IF NOT EXISTS fin_document_items_clearing_id_idx
  ON public.fin_document_items (clearing_id)
  WHERE clearing_id IS NOT NULL;

COMMENT ON COLUMN public.fin_document_items.clearing_id IS
  'Gemeinsame Ausgleichsgruppen-ID (analog SAP AUGBL). NULL = offener Posten.';

COMMENT ON COLUMN public.fin_document_items.cleared_at IS
  'Zeitpunkt des Postenausgleichs (analog SAP AUGDT). NULL = offener Posten.';

NOTIFY pgrst, 'reload schema';
