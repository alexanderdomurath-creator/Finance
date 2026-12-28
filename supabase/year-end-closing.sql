-- Stash: Jahresabschluss, Ergebnisvortrag (Konto 2010) & Periodensperre (fiscal_periods, analog SAP OB52 / F.16)
-- Einmalig im Supabase SQL-Editor ausführen. Vollständig idempotent.

-- 1. Bebuchbares Ergebnisvortragskonto 2010 unter Sammelkonto 2000 sicherstellen
--    (2000 bleibt als Sammelkonto unbebuchbar; SV-Buchungen laufen ausschließlich auf 2010)
--    Im Supabase SQL-Editor ist auth.uid() NULL -> user_id aus bestehenden fin_accounts übernehmen.
DO $$
DECLARE
  v_user_id uuid;
BEGIN
  FOR v_user_id IN
    SELECT DISTINCT user_id FROM public.fin_accounts WHERE user_id IS NOT NULL
  LOOP
    INSERT INTO public.fin_accounts (id, user_id, name, account_class, parent_id, is_active)
    VALUES
      ('2000', v_user_id, 'Eigenkapital / Eröffnungsbilanz', 'equity', NULL, true),
      ('2010', v_user_id, 'Ergebnisvortrag', 'equity', '2000', true),
      ('1330', v_user_id, 'Aktive Rechnungsabgrenzung (ARAP)', 'asset', '1300', true),
      ('2120', v_user_id, 'Sonstige Verbindlichkeiten', 'liability', '2100', true)
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
END $$;

-- 2. Tabelle für Periodensperren (analog SAP OB52)
CREATE TABLE IF NOT EXISTS public.fiscal_periods (
  user_id        uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  period         text NOT NULL CHECK (period ~ '^\d{4}(-\d{2})?$'),
  year           integer NOT NULL CHECK (year >= 2000 AND year <= 2100),
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_at      timestamptz,
  closing_belnr  text,
  closing_doc_id uuid,
  notes          text,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, period)
);

CREATE INDEX IF NOT EXISTS idx_fiscal_periods_year
  ON public.fiscal_periods (user_id, year, status);

ALTER TABLE public.fiscal_periods ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'fiscal_periods' AND policyname = 'fiscal_periods_own'
  ) THEN
    CREATE POLICY fiscal_periods_own
      ON public.fiscal_periods
      FOR ALL
      USING (user_id = auth.uid())
      WITH CHECK (user_id = auth.uid());
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.fiscal_periods TO authenticated;

-- 3. Serverseitige Sperrprüfung (Trigger auf fin_documents)
CREATE OR REPLACE FUNCTION public.fin_is_period_closed(p_date date, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.fiscal_periods fp
    WHERE fp.user_id = p_user_id
      AND fp.status = 'closed'
      AND (
        fp.period = to_char(p_date, 'YYYY-MM')
        OR fp.period = to_char(p_date, 'YYYY')
      )
  );
$function$;

CREATE OR REPLACE FUNCTION public.fin_guard_closed_period()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.posting_date IS NOT NULL
     AND public.fin_is_period_closed(NEW.posting_date, COALESCE(NEW.user_id, auth.uid()))
  THEN
    RAISE EXCEPTION 'Periode % / Geschäftsjahr % ist abgeschlossen und gesperrt.',
      to_char(NEW.posting_date, 'YYYY-MM'),
      to_char(NEW.posting_date, 'YYYY')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_fin_documents_period_guard ON public.fin_documents;
CREATE TRIGGER trg_fin_documents_period_guard
  BEFORE INSERT ON public.fin_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.fin_guard_closed_period();

NOTIFY pgrst, 'reload schema';