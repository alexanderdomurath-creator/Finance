-- Portfolio-Nebenbuch für Stash (Depot-Tab #depot)
-- Strikt getrennt vom Hauptbuch (FI): Buchgewinne/-verluste beeinflussen weder GuV noch Sparquote.
-- Optionale Verknüpfung einer Depot-Transaktion auf einen Hauptbuch-Beleg via journal_entry_id.
-- Idempotent ausführbar im Supabase SQL-Editor.

CREATE TABLE IF NOT EXISTS public.fin_portfolio_positions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  isin             text NOT NULL,
  name             text NOT NULL,
  broker           text,
  ticker_symbol    text,
  currency         text NOT NULL DEFAULT 'EUR',
  current_price    numeric(18,6),
  price_updated_at timestamptz,
  price_source     text NOT NULL DEFAULT 'manual' CHECK (price_source IN ('manual', 'api')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fin_portfolio_positions_user_isin_key UNIQUE (user_id, isin)
);

CREATE INDEX IF NOT EXISTS fin_portfolio_positions_user_idx
  ON public.fin_portfolio_positions (user_id, isin);

ALTER TABLE public.fin_portfolio_positions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS own_rows ON public.fin_portfolio_positions;
CREATE POLICY own_rows ON public.fin_portfolio_positions
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.fin_portfolio_positions TO authenticated;

CREATE TABLE IF NOT EXISTS public.fin_portfolio_txns (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  isin             text NOT NULL,
  name             text NOT NULL,
  txn_type         text NOT NULL CHECK (txn_type IN ('buy', 'sell', 'dividend', 'transfer_in', 'transfer_out')),
  shares           numeric(18,6) NOT NULL DEFAULT 0,
  price_per_share  numeric(18,6) NOT NULL DEFAULT 0,
  fees             numeric(14,2) NOT NULL DEFAULT 0,
  total_amount     numeric(14,2) NOT NULL DEFAULT 0,
  trade_date       date NOT NULL,
  broker           text NOT NULL CHECK (broker IN ('DKB', 'Trade Republic')),
  journal_entry_id uuid REFERENCES public.fin_documents(id) ON DELETE SET NULL,
  source_ref       text,
  note             text,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS fin_portfolio_txns_user_date_idx
  ON public.fin_portfolio_txns (user_id, trade_date DESC);

CREATE INDEX IF NOT EXISTS fin_portfolio_txns_user_isin_idx
  ON public.fin_portfolio_txns (user_id, isin);

CREATE INDEX IF NOT EXISTS fin_portfolio_txns_journal_idx
  ON public.fin_portfolio_txns (journal_entry_id)
  WHERE journal_entry_id IS NOT NULL;

ALTER TABLE public.fin_portfolio_txns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS own_rows ON public.fin_portfolio_txns;
CREATE POLICY own_rows ON public.fin_portfolio_txns
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.fin_portfolio_txns TO authenticated;

NOTIFY pgrst, 'reload schema';
