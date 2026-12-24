-- =====================================================================
-- Stash / Ember: Idempotente Supabase-SQL-Migration
-- 1. Verknüpft public.fin_document_items über optionales equipment_id
--    mit public.fin_assets (erweitert durch Ember-Equipment-Migration).
-- 2. Erstellt die Views public.v_equipment_tco und
--    public.v_equipment_tco_monthly (security_invoker = true).
--
-- Verifizierte Tabellen/Spalten:
-- - Equipment-Tabelle: public.fin_assets (id uuid, user_id uuid, name,
--   ownership_type, is_active)
-- - Buchungszeilen: public.fin_document_items (id, document_id, line_no,
--   account_id, amount [Soll +, Haben -], description, cost_object_id)
-- - Belegkopf: public.fin_documents (id, posting_date, status,
--   reversed_by_doc_id)
-- =====================================================================

-- 1. Optionale Spalte equipment_id an den Buchungszeilen
ALTER TABLE public.fin_document_items
  ADD COLUMN IF NOT EXISTS equipment_id uuid NULL
  REFERENCES public.fin_assets(id) ON DELETE SET NULL;

-- 2. Partieller Index für schnelle TCO-Abfragen & Drill-Downs
CREATE INDEX IF NOT EXISTS fin_items_equipment_idx
  ON public.fin_document_items (equipment_id)
  WHERE equipment_id IS NOT NULL;

-- 3. Gesamt-TCO je Equipment (strikt gefiltert auf Aufwandskonten 4xxx)
--    amount ist vorzeichenbehaftet: Soll = positiv (+), Haben = negativ (-).
--    Stornierte Belege sowie Bilanzkonten (z. B. 1010, 1310, 1410) sind
--    vollständig ausgeschlossen.
CREATE OR REPLACE VIEW public.v_equipment_tco
WITH (security_invoker = true)
AS
SELECT
  a.id AS equipment_id,
  a.user_id,
  a.name,
  a.ownership_type,
  a.is_active,
  ROUND(COALESCE(SUM(CASE WHEN i.account_id = '4410' THEN i.amount ELSE 0 END), 0), 2) AS running_auto_cost,
  ROUND(COALESCE(SUM(CASE WHEN i.account_id = '4800' THEN i.amount ELSE 0 END), 0), 2) AS depreciation_cost,
  ROUND(COALESCE(SUM(CASE WHEN i.account_id LIKE '4%' AND i.account_id NOT IN ('4410', '4800') THEN i.amount ELSE 0 END), 0), 2) AS other_expense_cost,
  ROUND(COALESCE(SUM(CASE WHEN i.account_id LIKE '4%' THEN i.amount ELSE 0 END), 0), 2) AS total_tco
FROM public.fin_assets a
LEFT JOIN public.fin_document_items i
  ON i.equipment_id = a.id
  AND i.account_id LIKE '4%'
  AND EXISTS (
    SELECT 1
    FROM public.fin_documents d
    WHERE d.id = i.document_id
      AND d.status <> 'reversed'
      AND d.reversed_by_doc_id IS NULL
  )
GROUP BY
  a.id,
  a.user_id,
  a.name,
  a.ownership_type,
  a.is_active;

-- 4. Monatliche TCO-Aggregation je Equipment (analog v_equipment_tco)
CREATE OR REPLACE VIEW public.v_equipment_tco_monthly
WITH (security_invoker = true)
AS
SELECT
  a.id AS equipment_id,
  a.user_id,
  a.name,
  a.ownership_type,
  a.is_active,
  DATE_TRUNC('month', d.posting_date)::date AS month,
  ROUND(COALESCE(SUM(CASE WHEN i.account_id = '4410' THEN i.amount ELSE 0 END), 0), 2) AS running_auto_cost,
  ROUND(COALESCE(SUM(CASE WHEN i.account_id = '4800' THEN i.amount ELSE 0 END), 0), 2) AS depreciation_cost,
  ROUND(COALESCE(SUM(CASE WHEN i.account_id LIKE '4%' AND i.account_id NOT IN ('4410', '4800') THEN i.amount ELSE 0 END), 0), 2) AS other_expense_cost,
  ROUND(COALESCE(SUM(CASE WHEN i.account_id LIKE '4%' THEN i.amount ELSE 0 END), 0), 2) AS total_tco
FROM public.fin_assets a
JOIN public.fin_document_items i
  ON i.equipment_id = a.id
  AND i.account_id LIKE '4%'
JOIN public.fin_documents d
  ON d.id = i.document_id
  AND d.status <> 'reversed'
  AND d.reversed_by_doc_id IS NULL
GROUP BY
  a.id,
  a.user_id,
  a.name,
  a.ownership_type,
  a.is_active,
  DATE_TRUNC('month', d.posting_date)::date;

GRANT SELECT ON public.v_equipment_tco TO authenticated;
GRANT SELECT ON public.v_equipment_tco_monthly TO authenticated;

NOTIFY pgrst, 'reload schema';
