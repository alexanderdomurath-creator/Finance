-- =====================================================================
-- migration_user_auth_rls.sql
-- Vollstaendiges User- & Auth-Konzept (Supabase Auth + RLS) fuer ember & Stash
--
-- Eigenschaften:
--   - 100 % idempotent (mehrfach gefahrlos ausfuehrbar)
--   - Nicht-destruktiv: bestehende sync_key-Spalten bleiben vorerst erhalten,
--     damit migrate_legacy_sync_key.sql anschliessend Daten ohne Verlust
--     auf auth.users.id umhaengen kann.
--   - Alle mandantenrelevanten Tabellen erhalten user_id uuid REFERENCES auth.users(id)
--     und strikte SELECT/INSERT/UPDATE/DELETE Policies auf auth.uid() = user_id.
--   - Globale Stammdaten (emission_factors) bleiben lesbar (authenticated/anon),
--     jedoch schreibgeschuetzt fuer normale User.
--   - Storage Bucket 'dms-receipts' bleibt privat mit <auth.uid()>/... Trennung.
--   - Tasker / Health-Connect Long-Lived-Tokens sind explizit ausgeklammert.
-- =====================================================================

-- ---------- 1. Ember-Tabellen: user_id nachruesten + RLS vorbereiten ----------
DO $$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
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
  FOREACH v_table IN ARRAY v_tables LOOP
    IF to_regclass(format('public.%I', v_table)) IS NOT NULL THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE DEFAULT auth.uid()',
        v_table
      );
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON public.%I (user_id)',
        v_table || '_user_id_idx',
        v_table
      );
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);

      -- Alte Policies nur ersetzen, sofern sie kollidieren koennten.
      -- Strikte Auth-Policies fuer eingeloggte User (auth.uid() = user_id):
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_auth_select', v_table);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_auth_insert', v_table);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_auth_update', v_table);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_auth_delete', v_table);

      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (auth.uid() = user_id)',
        v_table || '_auth_select', v_table
      );
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id)',
        v_table || '_auth_insert', v_table
      );
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)',
        v_table || '_auth_update', v_table
      );
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (auth.uid() = user_id)',
        v_table || '_auth_delete', v_table
      );

      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', v_table);
    END IF;
  END LOOP;
END $$;

-- Unique-Indexes fuer idempotente Upserts ueber (user_id, id)
DO $$
BEGIN
  IF to_regclass('public.fuel_sync') IS NOT NULL THEN
    -- Ein Cloud-State-Eintrag pro authentifiziertem User
    CREATE UNIQUE INDEX IF NOT EXISTS fuel_sync_user_id_uidx
      ON public.fuel_sync (user_id)
      WHERE user_id IS NOT NULL;
  END IF;

  IF to_regclass('public.materials') IS NOT NULL THEN
    CREATE UNIQUE INDEX IF NOT EXISTS materials_user_id_id_uidx
      ON public.materials (user_id, id)
      WHERE user_id IS NOT NULL;
  END IF;

  IF to_regclass('public.material_eans') IS NOT NULL THEN
    CREATE UNIQUE INDEX IF NOT EXISTS material_eans_user_id_id_uidx
      ON public.material_eans (user_id, id)
      WHERE user_id IS NOT NULL;
  END IF;

  IF to_regclass('public.bom_items') IS NOT NULL THEN
    CREATE UNIQUE INDEX IF NOT EXISTS bom_items_user_id_id_uidx
      ON public.bom_items (user_id, id)
      WHERE user_id IS NOT NULL;
  END IF;

  IF to_regclass('public.material_documents') IS NOT NULL THEN
    CREATE UNIQUE INDEX IF NOT EXISTS material_documents_user_id_id_uidx
      ON public.material_documents (user_id, id)
      WHERE user_id IS NOT NULL;
  END IF;

  IF to_regclass('public.material_document_items') IS NOT NULL THEN
    CREATE UNIQUE INDEX IF NOT EXISTS material_document_items_user_id_id_uidx
      ON public.material_document_items (user_id, id)
      WHERE user_id IS NOT NULL;
  END IF;

  IF to_regclass('public.receipt_headers') IS NOT NULL THEN
    CREATE UNIQUE INDEX IF NOT EXISTS receipt_headers_user_id_id_uidx
      ON public.receipt_headers (user_id, id)
      WHERE user_id IS NOT NULL;
  END IF;

  IF to_regclass('public.receipt_splits') IS NOT NULL THEN
    CREATE UNIQUE INDEX IF NOT EXISTS receipt_splits_user_id_id_uidx
      ON public.receipt_splits (user_id, id)
      WHERE user_id IS NOT NULL;
  END IF;

  IF to_regclass('public.medication_logs') IS NOT NULL THEN
    CREATE UNIQUE INDEX IF NOT EXISTS medication_logs_user_id_id_uidx
      ON public.medication_logs (user_id, id)
      WHERE user_id IS NOT NULL;
  END IF;

  IF to_regclass('public.habit_inventory_audit') IS NOT NULL THEN
    CREATE UNIQUE INDEX IF NOT EXISTS habit_inventory_audit_user_id_id_uidx
      ON public.habit_inventory_audit (user_id, id)
      WHERE user_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS habit_inventory_audit_user_idem_uidx
      ON public.habit_inventory_audit (user_id, idempotency_key)
      WHERE user_id IS NOT NULL;
  END IF;
END $$;

-- ---------- 2. Stash-Tabellen: strikte RLS-Policies vereinheitlichen ----------
DO $$
DECLARE
  v_table text;
  v_stash_tables text[] := ARRAY[
    'fin_accounts',
    'fin_merchants',
    'fin_documents',
    'fin_document_items',
    'fin_cost_objects',
    'fin_category_rules',
    'fin_assets',
    'fin_payslips',
    'fin_invoices',
    'fin_invoice_clearings',
    'fin_clearing_links',
    'fin_receipt_lines',
    'period_closings',
    'carbon_ledger',
    'user_profiles',
    'equipment_categories'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_stash_tables LOOP
    IF to_regclass(format('public.%I', v_table)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
      -- Alte catch-all oder Namensvarianten koennen bestehen bleiben oder durch
      -- explizite SELECT/INSERT/UPDATE/DELETE-Policies abgesichert werden.
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = v_table AND column_name = 'user_id'
      ) THEN
        EXECUTE format('DROP POLICY IF EXISTS own_rows ON public.%I', v_table);
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_select_own', v_table);
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_insert_own', v_table);
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_update_own', v_table);
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_delete_own', v_table);

        EXECUTE format(
          'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (auth.uid() = user_id)',
          v_table || '_select_own', v_table
        );
        EXECUTE format(
          'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id)',
          v_table || '_insert_own', v_table
        );
        EXECUTE format(
          'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)',
          v_table || '_update_own', v_table
        );
        EXECUTE format(
          'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (auth.uid() = user_id)',
          v_table || '_delete_own', v_table
        );
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', v_table);
      END IF;
    END IF;
  END LOOP;
END $$;

-- ---------- 3. user_profiles: Multi-Provider KI (gemini, openai, anthropic) ----------
DO $$
BEGIN
  IF to_regclass('public.user_profiles') IS NOT NULL THEN
    ALTER TABLE public.user_profiles DROP CONSTRAINT IF EXISTS user_profiles_ai_provider_check;
    ALTER TABLE public.user_profiles
      ADD CONSTRAINT user_profiles_ai_provider_check
      CHECK (ai_provider IN ('gemini', 'openai', 'anthropic'));
  END IF;
END $$;

-- ---------- 4. Globale Referenztabelle: emission_factors (Read-Only fuer User) ----------
DO $$
BEGIN
  IF to_regclass('public.emission_factors') IS NOT NULL THEN
    ALTER TABLE public.emission_factors ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS read_emission_factors ON public.emission_factors;
    DROP POLICY IF EXISTS emission_factors_read_authenticated ON public.emission_factors;
    DROP POLICY IF EXISTS emission_factors_read_anon ON public.emission_factors;

    CREATE POLICY emission_factors_read_authenticated
      ON public.emission_factors FOR SELECT
      TO authenticated
      USING (true);

    -- Optional fuer Sandbox/Offline-Voransicht ohne Login (nur SELECT, kein Schreibzugriff)
    CREATE POLICY emission_factors_read_anon
      ON public.emission_factors FOR SELECT
      TO anon
      USING (true);

    REVOKE INSERT, UPDATE, DELETE ON public.emission_factors FROM anon, authenticated;
    GRANT SELECT ON public.emission_factors TO anon, authenticated;
  END IF;
END $$;

-- ---------- 5. Supabase Storage Policies: Bucket 'dms-receipts' ----------
-- Pfade muessen mit <auth.uid()>/... beginnen. Nur Eigentuemer hat Zugriff.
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

-- Kein ungeschuetztes Client-DELETE (Auditierbarkeit von Belegen)
DROP POLICY IF EXISTS "dms_receipts_delete_own" ON storage.objects;

-- Schema-Cache in PostgREST neu laden
NOTIFY pgrst, 'reload schema';
