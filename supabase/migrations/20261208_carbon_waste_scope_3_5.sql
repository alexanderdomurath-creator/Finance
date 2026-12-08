-- Müll- & Abfall-Tracking (Scope 3.5) + Vermeidbare Verluste (Kto 4900)
-- Idempotent ausführbar im Supabase SQL-Editor. Setzt supabase/co2-carbon-ledger.sql voraus.

-- ---------- 1. carbon_ledger um category & fraction erweitern ----------
ALTER TABLE public.carbon_ledger
  ADD COLUMN IF NOT EXISTS category text,
  ADD COLUMN IF NOT EXISTS fraction text;

CREATE INDEX IF NOT EXISTS idx_carbon_ledger_category_fraction
  ON public.carbon_ledger (category, fraction);

-- ---------- 2. Standard-Emissionsfaktoren für Scope 3.5 Abfall (Richtwerte in kg CO2e / kg) ----------
INSERT INTO public.emission_factors (category, unit, factor_kg_co2e, valid_from, valid_to, source_note)
VALUES
  ('waste_residual',  'kg', 0.350000, '2024-01-01', null, 'Scope 3.5 Restmüll (Richtwert)'),
  ('waste_organic',   'kg', 0.150000, '2024-01-01', null, 'Scope 3.5 Biomüll / Verderb (Richtwert)'),
  ('waste_recycling', 'kg', 0.030000, '2024-01-01', null, 'Scope 3.5 Wertstoff / Recycling (Richtwert)'),
  ('waste_bulky',     'kg', 0.500000, '2024-01-01', null, 'Scope 3.5 Sperrmüll (Richtwert)')
ON CONFLICT (category, unit, valid_from) DO NOTHING;

NOTIFY pgrst, 'reload schema';
