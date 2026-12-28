-- Kalkulatorische Eigenleistungsverrechnung (ILV / CO) über separate Tabelle public.time_ledger.
-- Strikt getrennt vom Hauptbuch (FI): keine Buchungen in fin_documents / fin_document_items,
-- keine neuen Sachkontenklassen. GuV, Bilanz und Cash-Flow bleiben vollständig unberührt.
-- Im Supabase SQL-Editor ausführen. Idempotent.

CREATE TABLE IF NOT EXISTS public.time_ledger (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  booking_date   date NOT NULL,
  internal_order text NOT NULL,                              -- z. B. 'IO-UMZUG-HH-2027' oder Code '10001'
  cost_center    text DEFAULT '1000',                        -- optionale Bezugs-Kostenstelle
  activity_type  text NOT NULL,                              -- PACKEN, FAHREN, TRAGEN, AUFBAU, ORGA, REINIGUNG oder Freitext
  rate_profile   text NOT NULL CHECK (rate_profile IN ('OPPORTUNITY', 'MARKET_HELPER')),
  hours          numeric(6,2) NOT NULL CHECK (hours > 0),
  hourly_rate    numeric(10,2) NOT NULL CHECK (hourly_rate >= 0),
  total_imputed  numeric(12,2) GENERATED ALWAYS AS (hours * hourly_rate) STORED,
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS time_ledger_user_order_idx
  ON public.time_ledger (user_id, internal_order);
CREATE INDEX IF NOT EXISTS time_ledger_user_date_idx
  ON public.time_ledger (user_id, booking_date DESC);
CREATE INDEX IF NOT EXISTS time_ledger_user_profile_idx
  ON public.time_ledger (user_id, rate_profile);

ALTER TABLE public.time_ledger ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS own_rows ON public.time_ledger;
CREATE POLICY own_rows ON public.time_ledger
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.time_ledger TO authenticated;

NOTIFY pgrst, 'reload schema';