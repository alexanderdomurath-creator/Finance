-- Optionaler Seed für Bus / ÖPNV in emission_factors (Fallback 0,080 kg CO2e/pkm ist im Client hinterlegt)
-- Idempotent ausführbar im Supabase SQL-Editor.
insert into public.emission_factors (category, unit, factor_kg_co2e, valid_from, valid_to, source_note)
values
  ('bus', 'km', 0.080000, '2024-01-01', null, 'UBA Linienbus / ÖPNV (Richtwert)')
on conflict (category, unit, valid_from) do nothing;

notify pgrst, 'reload schema';
