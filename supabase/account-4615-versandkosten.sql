-- Konto 4615 (Versandkosten) unterhalb von 4600 (Persönliches & Familie) anlegen.
-- Idempotent: überspringt Benutzer, bei denen das Konto bereits existiert.
-- Im Supabase SQL-Editor ist auth.uid() NULL -> user_id aus bestehenden fin_accounts übernehmen.
DO $$
DECLARE
  v_user_id uuid;
BEGIN
  FOR v_user_id IN
    SELECT DISTINCT user_id FROM public.fin_accounts WHERE user_id IS NOT NULL
  LOOP
    INSERT INTO public.fin_accounts (id, user_id, name, account_class, parent_id, is_active)
    VALUES ('4615', v_user_id, 'Versandkosten', 'expense', '4600', true)
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
END $$;
