-- =====================================================================
-- migrate_legacy_sync_key.sql
-- Einmalige, sichere Uebernahme bestehender Daten mit altem sync_key
-- auf die neue Supabase Auth user_id (auth.users.id).
--
-- Voraussetzung:
--   1. migration_user_auth_rls.sql wurde erfolgreich ausgefuehrt.
--   2. Du hast dich mindestens einmal in ember / Stash per Supabase Auth
--      angemeldet (damit dein User in auth.users existiert).
--   3. Trage unten deinen bisherigen sync_key und deine E-Mail-Adresse ein.
--
-- Idempotent: Bereits migrierte Zeilen (user_id IS NOT NULL) werden nie
-- ueberschrieben.
-- =====================================================================

DO $$
DECLARE
  -- HIER ANPASSEN:
  v_legacy_sync_key text := 'HIER_ALTER_SYNC_KEY_EINTRAGEN';
  v_target_email    text := 'HIER_DEINE_EMAIL_EINTRAGEN';

  v_target_user_id  uuid;
  v_table           text;
  v_updated         bigint;
  v_remaining       bigint;
  v_tables          text[] := ARRAY[
    'fuel_sync',
    'materials',
    'material_eans',
    'bom_items',
    'material_documents',
    'material_document_items',
    'receipt_headers',
    'receipt_splits',
    'medication_logs',
    'habit_inventory_audit',
    'daily_health_metrics',
    'waste_ledger',
    'time_ledger',
    'timeline_visits'
  ];
BEGIN
  IF v_legacy_sync_key = 'HIER_ALTER_SYNC_KEY_EINTRAGEN' OR v_target_email = 'HIER_DEINE_EMAIL_EINTRAGEN' THEN
    RAISE EXCEPTION 'Bitte zuerst v_legacy_sync_key und v_target_email im Skript eintragen.';
  END IF;

  SELECT id INTO v_target_user_id
  FROM auth.users
  WHERE lower(email) = lower(btrim(v_target_email))
  LIMIT 1;

  IF v_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Kein Benutzer in auth.users fuer E-Mail "%" gefunden.', v_target_email;
  END IF;

  RAISE NOTICE 'Starte Migration fuer sync_key="%" -> user_id=% (%)',
    v_legacy_sync_key, v_target_user_id, v_target_email;

  FOREACH v_table IN ARRAY v_tables LOOP
    IF to_regclass(format('public.%I', v_table)) IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = v_table AND column_name = 'sync_key'
       )
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = v_table AND column_name = 'user_id'
       )
    THEN
      EXECUTE format(
        'UPDATE public.%I SET user_id = $1 WHERE sync_key = $2 AND user_id IS NULL',
        v_table
      ) USING v_target_user_id, v_legacy_sync_key;
      GET DIAGNOSTICS v_updated = ROW_COUNT;

      EXECUTE format(
        'SELECT count(*) FROM public.%I WHERE user_id IS NULL',
        v_table
      ) INTO v_remaining;

      RAISE NOTICE 'Tabelle %: % Zeile(n) migriert, % Zeile(n) noch ohne user_id.',
        v_table, v_updated, v_remaining;
    END IF;
  END LOOP;
END $$;

-- =====================================================================
-- VERIFIKATION (manuell ausfuehren):
-- Pruefe, ob in keiner Tabelle mehr Zeilen mit user_id IS NULL vorliegen:
--
-- SELECT 'fuel_sync' AS tbl, count(*) FILTER (WHERE user_id IS NULL) AS missing_uid, count(*) AS total FROM public.fuel_sync
-- UNION ALL SELECT 'materials', count(*) FILTER (WHERE user_id IS NULL), count(*) FROM public.materials
-- UNION ALL SELECT 'material_documents', count(*) FILTER (WHERE user_id IS NULL), count(*) FROM public.material_documents
-- UNION ALL SELECT 'receipt_headers', count(*) FILTER (WHERE user_id IS NULL), count(*) FROM public.receipt_headers
-- UNION ALL SELECT 'receipt_splits', count(*) FILTER (WHERE user_id IS NULL), count(*) FROM public.receipt_splits;
-- =====================================================================

-- =====================================================================
-- ABSCHLUSS (ERST AUSFUEHREN, WENN OBIGE VERIFIKATION 0 missing_uid ZEIGT
-- UND BEIDE APPS ERFOLGREICH PER SUPABASE AUTH LAUFEN!):
--
-- 1. Alte x-sync-key Policies entfernen:
--    DROP POLICY IF EXISTS mat_sync ON public.materials;
--    DROP POLICY IF EXISTS mean_sync ON public.material_eans;
--    DROP POLICY IF EXISTS bom_sync ON public.bom_items;
--    DROP POLICY IF EXISTS mdoc_sync ON public.material_documents;
--    DROP POLICY IF EXISTS mdi_sync ON public.material_document_items;
--    DROP POLICY IF EXISTS rh_sync ON public.receipt_headers;
--    DROP POLICY IF EXISTS rs_sync ON public.receipt_splits;
--    DROP POLICY IF EXISTS medlog_sync ON public.medication_logs;
--    DROP POLICY IF EXISTS habit_inv_audit_sync ON public.habit_inventory_audit;
--    DROP POLICY IF EXISTS fuel_sync_policy ON public.fuel_sync;
--
-- 2. anon-Schreibrechte auf mandantenrelevanten Ember-Tabellen entziehen:
--    REVOKE INSERT, UPDATE, DELETE ON public.fuel_sync, public.materials,
--      public.material_eans, public.bom_items, public.material_documents,
--      public.material_document_items, public.receipt_headers, public.receipt_splits,
--      public.medication_logs, public.habit_inventory_audit FROM anon;
--
-- 3. user_id auf NOT NULL setzen (optional, erst nach Vollpruefung):
--    ALTER TABLE public.fuel_sync ALTER COLUMN user_id SET NOT NULL;
--    ALTER TABLE public.materials ALTER COLUMN user_id SET NOT NULL;
--    ALTER TABLE public.material_documents ALTER COLUMN user_id SET NOT NULL;
--    ALTER TABLE public.receipt_headers ALTER COLUMN user_id SET NOT NULL;
--    ALTER TABLE public.receipt_splits ALTER COLUMN user_id SET NOT NULL;
--
-- NOTIFY pgrst, 'reload schema';
-- =====================================================================
