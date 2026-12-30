-- Idempotente Migration: erweitert fin_documents_source_check um fehlende Abschluss-Quellen
-- ('year_end_closing' für Saldovortrag SV, 'afa_run' für AfA-Lauf AB) sowie 'reversal'.
-- Alle 6 bestehenden Werte bleiben unverändert erhalten.
-- Sicher mehrfach ausführbar im Supabase SQL-Editor.

ALTER TABLE public.fin_documents
  DROP CONSTRAINT IF EXISTS fin_documents_source_check;

ALTER TABLE public.fin_documents
  ADD CONSTRAINT fin_documents_source_check
  CHECK (source IN (
    'bank_import',
    'ember_receipt',
    'ember_consumption',
    'manual',
    'manual_clearing',
    'manual_clearing_diff',
    'year_end_closing',
    'afa_run',
    'reversal'
  ));

NOTIFY pgrst, 'reload schema';

-- =====================================================================
-- Verifikation (optional nach Ausführung im SQL-Editor):
-- SELECT conname, pg_get_constraintdef(oid) AS definition
-- FROM pg_constraint
-- WHERE conrelid = 'public.fin_documents'::regclass
--   AND conname = 'fin_documents_source_check';
-- =====================================================================
