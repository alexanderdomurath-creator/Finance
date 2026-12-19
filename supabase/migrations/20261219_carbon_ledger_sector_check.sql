-- =====================================================================
-- carbon_ledger_sector_check: Konsolidierung & Härtung (ember <-> Stash)
-- Idempotent ausführbar im Supabase SQL-Editor.
-- Setzt supabase/co2-carbon-ledger.sql voraus.
--
-- Abstimmung:
--   DB-Constraint & Stash-Consumer (carbon.js, carbonCards.js, carbonView.js,
--   timelineCarbon.js) verwenden ausschließlich die 4 kanonischen Kleinbuchstaben-
--   Sektoren:
--     'mobility'    (Mobilität / Tank / Timeline)
--     'housing'     (Wohnen, Energie, Haushalt & Scope-3.5-Abfall)
--     'nutrition'   (Ernährung / Lebensmittel / Direktverzehr)
--     'consumption' (Konsum / Non-Food / Sonstiges / Dienstleistungen)
--
--   Achtung: Keine neuen Werte wie 'FOOD', 'MOBILITY', 'HOUSEHOLD' oder 'waste'
--   aufnehmen – Stash summiert in bySector ausschließlich diese 4 Schlüssel;
--   abweichende Legacy-/Producer-Werte werden vorab deterministisch gemappt.
-- =====================================================================

-- 1. Vorab-Prüfung & sichere Normalisierung bestehender Zeilen in public.carbon_ledger
DO $$
DECLARE
  v_invalid_before int;
  v_invalid_after  int;
BEGIN
  SELECT count(*) INTO v_invalid_before
  FROM public.carbon_ledger
  WHERE sector IS NULL
     OR sector <> ALL (ARRAY['mobility'::text, 'housing'::text, 'nutrition'::text, 'consumption'::text]);

  IF v_invalid_before > 0 THEN
    RAISE NOTICE 'carbon_ledger: % Zeile(n) außerhalb der 4 kanonischen Sektoren gefunden – normalisiere vor Constraint-Prüfung.', v_invalid_before;

    UPDATE public.carbon_ledger
    SET sector = CASE
      WHEN lower(btrim(coalesce(sector, ''))) IN (
        'mobility', 'mobilitaet', 'mobilität', 'transport', 'travel', 'reise', 'reisen', 'auto', 'pkw', 'fuel', 'sprit', 'tank', 'verkehr'
      ) THEN 'mobility'
      WHEN lower(btrim(coalesce(sector, ''))) IN (
        'housing', 'wohnen', 'household', 'haushalt', 'home', 'energy', 'energie', 'strom', 'heizung', 'waste', 'müll', 'muell', 'abfall'
      ) THEN 'housing'
      WHEN lower(btrim(coalesce(sector, ''))) IN (
        'nutrition', 'food', 'ernährung', 'ernaehrung', 'lebensmittel', 'essen', 'getränke', 'getraenke'
      ) THEN 'nutrition'
      WHEN lower(btrim(coalesce(sector, ''))) IN (
        'consumption', 'konsum', 'nonfood', 'non-food', 'other', 'sonstiges', 'services', 'dienstleistung', 'dienstleistungen'
      ) THEN 'consumption'
      -- Aktivitäts-basierter Fallback, falls sector NULL/Leerstring/unbekannt ist
      WHEN lower(coalesce(activity_type, '')) ~ '^(car_|public_transit|train_|flight|cycling|running|walking|bus|tram|rail|bike|mobility_)' THEN 'mobility'
      WHEN lower(coalesce(activity_type, '')) ~ '^food_' THEN 'nutrition'
      WHEN lower(coalesce(activity_type, '')) ~ '^(waste_|household_|heating_|electricity|energy_)' THEN 'housing'
      ELSE 'consumption'
    END
    WHERE sector IS NULL
       OR sector <> ALL (ARRAY['mobility'::text, 'housing'::text, 'nutrition'::text, 'consumption'::text]);
  END IF;

  SELECT count(*) INTO v_invalid_after
  FROM public.carbon_ledger
  WHERE sector IS NULL
     OR sector <> ALL (ARRAY['mobility'::text, 'housing'::text, 'nutrition'::text, 'consumption'::text]);

  IF v_invalid_after > 0 THEN
    RAISE EXCEPTION 'carbon_ledger: Nach Normalisierung verbleiben % ungültige sector-Zeile(n). Migration abgebrochen.', v_invalid_after;
  END IF;
END $$;

-- 2. Check-Constraint auf public.carbon_ledger sicher und idempotent ersetzen
ALTER TABLE public.carbon_ledger
  DROP CONSTRAINT IF EXISTS carbon_ledger_sector_check;

ALTER TABLE public.carbon_ledger
  ADD CONSTRAINT carbon_ledger_sector_check
  CHECK (sector = ANY (ARRAY['mobility'::text, 'housing'::text, 'nutrition'::text, 'consumption'::text]));

-- 3. Optional: fin_cost_objects.default_sector auf exakt denselben Zielstand prüfen & angleichen
DO $$
BEGIN
  IF to_regclass('public.fin_cost_objects') IS NOT NULL THEN
    UPDATE public.fin_cost_objects
    SET default_sector = CASE
      WHEN lower(btrim(default_sector)) IN ('mobility', 'mobilitaet', 'mobilität', 'transport', 'travel', 'fuel') THEN 'mobility'
      WHEN lower(btrim(default_sector)) IN ('housing', 'wohnen', 'household', 'haushalt', 'energy', 'energie', 'waste', 'abfall') THEN 'housing'
      WHEN lower(btrim(default_sector)) IN ('nutrition', 'food', 'ernährung', 'ernaehrung', 'lebensmittel') THEN 'nutrition'
      WHEN lower(btrim(default_sector)) IN ('consumption', 'konsum', 'nonfood', 'non-food', 'other', 'sonstiges', 'services') THEN 'consumption'
      ELSE NULL
    END
    WHERE default_sector IS NOT NULL
      AND default_sector <> ALL (ARRAY['mobility'::text, 'housing'::text, 'nutrition'::text, 'consumption'::text]);

    ALTER TABLE public.fin_cost_objects
      DROP CONSTRAINT IF EXISTS fin_cost_objects_sector_chk;

    ALTER TABLE public.fin_cost_objects
      ADD CONSTRAINT fin_cost_objects_sector_chk
      CHECK (default_sector IS NULL OR default_sector = ANY (ARRAY['mobility'::text, 'housing'::text, 'nutrition'::text, 'consumption'::text]));
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

-- =====================================================================
-- Verifikations-Queries (nach Ausführung manuell im SQL-Editor prüfen):
--
-- SELECT conname, pg_get_constraintdef(oid) AS definition
-- FROM pg_constraint
-- WHERE conrelid = 'public.carbon_ledger'::regclass
--   AND conname = 'carbon_ledger_sector_check';
--
-- SELECT sector, count(*) AS cnt
-- FROM public.carbon_ledger
-- GROUP BY sector
-- ORDER BY sector;
-- =====================================================================
