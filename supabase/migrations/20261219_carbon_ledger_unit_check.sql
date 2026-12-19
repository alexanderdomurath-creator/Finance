-- =====================================================================
-- carbon_ledger_unit_check: Konsolidierung & Härtung (ember <-> Stash)
-- Idempotent ausführbar im Supabase SQL-Editor.
-- Setzt supabase/co2-carbon-ledger.sql voraus.
--
-- Abstimmung:
--   DB-Constraint, emission_factors & Stash-Consumer (carbon.js, carbonView.js,
--   timelineCarbon.js) verwenden ausschließlich die 5 kanonischen Kleinbuchstaben-
--   Einheiten:
--     'km'    (Strecke / Mobilität / Flüge / Bahn / Timeline)
--     'liter' (Kraftstoffvolumen: Benzin / Diesel)
--     'kwh'   (Energie: Strom / Heizung / Haushaltsgeräte)
--     'eur'   (Ausgabenbasierte Faktoren, z. B. Bahntickets)
--     'kg'    (Masse: Lebensmittel, Direktverzehr, Scope-3.5-Abfall)
--
--   Wichtig: Bei Umrechnung (z. B. g -> kg, ml -> liter/kg, m -> km) wird
--   `quantity` konsistent mit `unit` skaliert (keine bloße String-Ersetzung).
--   Nicht zuordenbare Zeilen lassen die Migration bewusst mit EXCEPTION abbrechen.
-- =====================================================================

-- 1. Vorab-Prüfung & sichere Normalisierung inkl. Wertskalierung in public.carbon_ledger
DO $$
DECLARE
  v_invalid_before int;
  v_invalid_after  int;
BEGIN
  SELECT count(*) INTO v_invalid_before
  FROM public.carbon_ledger
  WHERE unit IS NULL
     OR unit <> ALL (ARRAY['km'::text, 'liter'::text, 'kwh'::text, 'eur'::text, 'kg'::text]);

  IF v_invalid_before > 0 THEN
    RAISE NOTICE 'carbon_ledger: % Zeile(n) außerhalb der 5 kanonischen Einheiten gefunden – normalisiere vor Constraint-Prüfung.', v_invalid_before;

    UPDATE public.carbon_ledger
    SET
      quantity = CASE
        WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('m', 'meter') THEN round(quantity * 0.001, 4)
        WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('g', 'gr', 'gram', 'gramm') THEN round(quantity * 0.001, 4)
        WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('100g', '100ml') THEN round(quantity * 0.1, 4)
        WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') = 'ml' THEN round(quantity * 0.001, 4)
        WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('mwh') THEN round(quantity * 1000, 4)
        WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('t', 'to', 'tonne') THEN round(quantity * 1000, 4)
        ELSE quantity
      END,
      unit = CASE
        WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('km', 'kilometer', 'pkm', 'm', 'meter') THEN 'km'
        WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('liter', 'litre', 'l', 'lt', 'ltr') THEN 'liter'
        WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('ml', '100ml')
          AND lower(coalesce(activity_type, '')) ~ '^car_' THEN 'liter'
        WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('ml', '100ml') THEN 'kg'
        WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('kwh', 'mwh') THEN 'kwh'
        WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('eur', 'euro', '€') THEN 'eur'
        WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('kg', 'kilogram', 'kilogramm', 'g', 'gr', 'gram', 'gramm', '100g', 't', 'to', 'tonne') THEN 'kg'
        ELSE unit
      END
    WHERE unit IS NULL
       OR unit <> ALL (ARRAY['km'::text, 'liter'::text, 'kwh'::text, 'eur'::text, 'kg'::text]);
  END IF;

  SELECT count(*) INTO v_invalid_after
  FROM public.carbon_ledger
  WHERE unit IS NULL
     OR unit <> ALL (ARRAY['km'::text, 'liter'::text, 'kwh'::text, 'eur'::text, 'kg'::text]);

  IF v_invalid_after > 0 THEN
    RAISE EXCEPTION 'carbon_ledger: Nach Normalisierung verbleiben % ungültige unit-Zeile(n). Bitte manuell prüfen (z. B. Vorgang -> kwh). Migration abgebrochen.', v_invalid_after;
  END IF;
END $$;

-- 2. Check-Constraint auf public.carbon_ledger sicher und idempotent ersetzen
ALTER TABLE public.carbon_ledger
  DROP CONSTRAINT IF EXISTS carbon_ledger_unit_check;

ALTER TABLE public.carbon_ledger
  ADD CONSTRAINT carbon_ledger_unit_check
  CHECK (unit = ANY (ARRAY['km'::text, 'liter'::text, 'kwh'::text, 'eur'::text, 'kg'::text]));

-- 3. Optional: emission_factors.unit auf denselben Zielstand prüfen & angleichen
DO $$
BEGIN
  IF to_regclass('public.emission_factors') IS NOT NULL THEN
    UPDATE public.emission_factors
    SET unit = CASE
      WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('km', 'kilometer', 'pkm') THEN 'km'
      WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('liter', 'litre', 'l', 'lt', 'ltr') THEN 'liter'
      WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') = 'kwh' THEN 'kwh'
      WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('eur', 'euro', '€') THEN 'eur'
      WHEN replace(lower(btrim(coalesce(unit, ''))), ' ', '') IN ('kg', 'kilogram', 'kilogramm') THEN 'kg'
      ELSE unit
    END
    WHERE unit IS NULL
       OR unit <> ALL (ARRAY['km'::text, 'liter'::text, 'kwh'::text, 'eur'::text, 'kg'::text]);

    ALTER TABLE public.emission_factors
      DROP CONSTRAINT IF EXISTS emission_factors_unit_check;

    ALTER TABLE public.emission_factors
      ADD CONSTRAINT emission_factors_unit_check
      CHECK (unit = ANY (ARRAY['km'::text, 'liter'::text, 'kwh'::text, 'eur'::text, 'kg'::text]));
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

-- =====================================================================
-- Verifikations-Queries (nach Ausführung manuell im SQL-Editor prüfen):
--
-- SELECT conname, pg_get_constraintdef(oid) AS definition
-- FROM pg_constraint
-- WHERE conrelid = 'public.carbon_ledger'::regclass
--   AND conname = 'carbon_ledger_unit_check';
--
-- SELECT unit, count(*) AS cnt
-- FROM public.carbon_ledger
-- GROUP BY unit
-- ORDER BY unit;
--
-- SELECT unit, count(*) AS cnt
-- FROM public.emission_factors
-- GROUP BY unit
-- ORDER BY unit;
-- =====================================================================
