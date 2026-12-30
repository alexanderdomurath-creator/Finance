-- Idempotente Migration: erlaubt 'google_timeline' in public.carbon_ledger.source_system
-- Sicher mehrfach ausführbar im Supabase SQL-Editor.
DO $$
DECLARE
  v_constraint text;
BEGIN
  SELECT c.conname
    INTO v_constraint
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'carbon_ledger'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%source_system%';

  IF v_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.carbon_ledger DROP CONSTRAINT %I', v_constraint);
  END IF;

  ALTER TABLE public.carbon_ledger
    ADD CONSTRAINT carbon_ledger_source_system_check
    CHECK (source_system IN (
      'amber_inventory',
      'finance_import',
      'manual_travel',
      'google_timeline',
      'reconciliation'
    ));
END $$;

NOTIFY pgrst, 'reload schema';
