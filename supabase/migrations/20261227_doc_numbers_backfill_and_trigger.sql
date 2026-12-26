-- =============================================================================
-- Stash: Belegnummern-Migration (Backfill), Dry-Run, Rollback & Auto-Trigger
-- Datei: supabase/migrations/20261227_doc_numbers_backfill_and_trigger.sql
--
-- Format: {PRÄFIX}-{GJAHR}-{4-stellig} (z. B. BK-2026-0001, RE-2026-0042)
-- Belegarten-Präfixe:
--   BK – Bank / DKB- & PayPal-Import
--   RE – Rechnungen & ember-Kassenbons
--   ST – Storno / Umkehrbuchung
--   MA – Manuelle Buchung (Fallback)
--   AB – Abschreibung / Anlagen (fin_assets / 48xx)
--   UM – Umbuchung / Verrechnung (z. B. Pfand 1320)
--
-- Reales Schema (geprüft gegen Repo-Migrationen):
--   Tabelle:   public.fin_documents
--   Spalten:   id (uuid), user_id (uuid), doc_date (date), posting_date (date),
--              created_at (timestamptz), status (text), reversed_by_doc_id (uuid),
--              source (text), raw_hash (text), ember_receipt_id, reversal_of_key (text)
--   Position:  public.fin_document_items (document_id, account_id, description)
--
-- Ausführung im Supabase SQL-Editor:
--   1. Optional zuerst den auskommentierten DRY-RUN-Block unten ausführen.
--   2. Danach den Hauptblock (BEGIN; ... COMMIT;) einmalig ausführen.
--   3. Bei Bedarf an Heuristik-Korrekturen: den auskommentierten ROLLBACK-Block
--      am Dateiende nutzen und die Migration angepasst erneut ausführen.
-- =============================================================================


-- =============================================================================
-- TEIL 0: DRY-RUN-VORSCHAU (nur SELECT, schreibt nichts)
-- Zum Prüfen der heuristischen doc_type-Zuordnung vor dem Backfill auskommentieren
-- bzw. markiert im Supabase SQL-Editor ausführen.
-- =============================================================================
/*
WITH classified AS (
  SELECT
    d.id,
    d.posting_date,
    d.created_at,
    d.source,
    d.status,
    EXTRACT(YEAR FROM COALESCE(d.posting_date, d.doc_date, d.created_at::date, CURRENT_DATE))::int AS gjahr,
    CASE
      WHEN LOWER(COALESCE(d.status, '')) = 'reversed'
        OR d.reversed_by_doc_id IS NOT NULL
        OR d.reversal_of_key IS NOT NULL
        OR LOWER(COALESCE(d.source, '')) = 'reversal'
        THEN 'ST'
      WHEN LOWER(COALESCE(d.source, '')) IN ('ember_receipt', 'invoice')
        OR d.ember_receipt_id IS NOT NULL
        THEN 'RE'
      WHEN LOWER(COALESCE(d.source, '')) IN ('manual_clearing_diff', 'transfer', 'clearing')
        OR EXISTS (
          SELECT 1 FROM public.fin_document_items i
          WHERE i.document_id = d.id AND i.account_id = '1320'
        )
        THEN 'UM'
      WHEN LOWER(COALESCE(d.source, '')) IN ('asset', 'depreciation', 'fin_assets', 'afa')
        OR EXISTS (
          SELECT 1 FROM public.fin_document_items i
          WHERE i.document_id = d.id AND i.account_id ~ '^48[0-9]{2}$'
        )
        THEN 'AB'
      WHEN LOWER(COALESCE(d.source, '')) IN ('bank_import', 'csv', 'paypal', 'dkb')
        THEN 'BK'
      ELSE 'MA'
    END AS predicted_doc_type
  FROM public.fin_documents d
),
numbered AS (
  SELECT
    c.*,
    ROW_NUMBER() OVER (
      PARTITION BY c.predicted_doc_type, c.gjahr
      ORDER BY COALESCE(c.posting_date, c.created_at::date) ASC, c.created_at ASC, c.id ASC
    ) AS rn
  FROM classified c
)
-- 0a. Zählung & Nummernspanne je (doc_type, gjahr)
SELECT
  predicted_doc_type AS doc_type,
  gjahr,
  COUNT(*) AS anzahl,
  predicted_doc_type || '-' || gjahr::text || '-' ||
    CASE WHEN LENGTH(MIN(rn)::text) < 4 THEN LPAD(MIN(rn)::text, 4, '0') ELSE MIN(rn)::text END AS erste_nummer,
  predicted_doc_type || '-' || gjahr::text || '-' ||
    CASE WHEN LENGTH(MAX(rn)::text) < 4 THEN LPAD(MAX(rn)::text, 4, '0') ELSE MAX(rn)::text END AS letzte_nummer
FROM numbered
GROUP BY predicted_doc_type, gjahr
ORDER BY gjahr DESC, predicted_doc_type ASC;

-- 0b. Stichprobe (erste 30 Belege)
SELECT
  predicted_doc_type || '-' || gjahr::text || '-' ||
    CASE WHEN LENGTH(rn::text) < 4 THEN LPAD(rn::text, 4, '0') ELSE rn::text END AS preview_doc_number,
  predicted_doc_type,
  gjahr,
  posting_date,
  status,
  source,
  id
FROM numbered
ORDER BY gjahr DESC, predicted_doc_type ASC, rn ASC
LIMIT 30;
*/


-- =============================================================================
-- HAUPTBLOCK: Spalten, Idempotenter Backfill, Index, Counter & Trigger
-- =============================================================================
BEGIN;

-- 1. Spalten idempotent ergänzen
ALTER TABLE public.fin_documents
  ADD COLUMN IF NOT EXISTS doc_type text,
  ADD COLUMN IF NOT EXISTS doc_number text;

-- 2. Heuristische Klassifizierung für Belege mit doc_type IS NULL
--    (Bestehende doc_type-Werte werden niemals überschrieben.)
UPDATE public.fin_documents d
SET doc_type = CASE
  WHEN LOWER(COALESCE(d.status, '')) = 'reversed'
    OR d.reversed_by_doc_id IS NOT NULL
    OR d.reversal_of_key IS NOT NULL
    OR LOWER(COALESCE(d.source, '')) = 'reversal'
    THEN 'ST'
  WHEN LOWER(COALESCE(d.source, '')) IN ('ember_receipt', 'invoice')
    OR d.ember_receipt_id IS NOT NULL
    THEN 'RE'
  WHEN LOWER(COALESCE(d.source, '')) IN ('manual_clearing_diff', 'transfer', 'clearing')
    OR EXISTS (
      SELECT 1 FROM public.fin_document_items i
      WHERE i.document_id = d.id AND i.account_id = '1320'
    )
    THEN 'UM'
  WHEN LOWER(COALESCE(d.source, '')) IN ('asset', 'depreciation', 'fin_assets', 'afa')
    OR EXISTS (
      SELECT 1 FROM public.fin_document_items i
      WHERE i.document_id = d.id AND i.account_id ~ '^48[0-9]{2}$'
    )
    THEN 'AB'
  WHEN LOWER(COALESCE(d.source, '')) IN ('bank_import', 'csv', 'paypal', 'dkb')
    THEN 'BK'
  ELSE 'MA'
END
WHERE d.doc_type IS NULL;

-- 3. Deterministischer Backfill für alle Zeilen mit doc_number IS NULL
--    Fortlaufend nach evtl. bereits vorhandenen Nummern pro (doc_type, gjahr).
WITH existing_max AS (
  SELECT
    d.doc_type,
    (REGEXP_MATCH(d.doc_number, '^[A-Z]{2}-([0-9]{4})-([0-9]+)$'))[1]::int AS gjahr,
    MAX((REGEXP_MATCH(d.doc_number, '^[A-Z]{2}-([0-9]{4})-([0-9]+)$'))[2]::int) AS max_no
  FROM public.fin_documents d
  WHERE d.doc_number IS NOT NULL
    AND d.doc_number ~ '^[A-Z]{2}-[0-9]{4}-[0-9]+$'
  GROUP BY 1, 2
),
to_number AS (
  SELECT
    d.id,
    COALESCE(NULLIF(UPPER(BTRIM(d.doc_type)), ''), 'MA') AS doc_type,
    EXTRACT(YEAR FROM COALESCE(d.posting_date, d.doc_date, d.created_at::date, CURRENT_DATE))::int AS gjahr,
    ROW_NUMBER() OVER (
      PARTITION BY
        COALESCE(NULLIF(UPPER(BTRIM(d.doc_type)), ''), 'MA'),
        EXTRACT(YEAR FROM COALESCE(d.posting_date, d.doc_date, d.created_at::date, CURRENT_DATE))::int
      ORDER BY
        COALESCE(d.posting_date, d.doc_date, d.created_at::date) ASC,
        d.created_at ASC,
        d.id ASC
    ) AS rn
  FROM public.fin_documents d
  WHERE d.doc_number IS NULL
)
UPDATE public.fin_documents d
SET doc_number = t.doc_type || '-' || t.gjahr::text || '-' ||
  CASE
    WHEN LENGTH((COALESCE(em.max_no, 0) + t.rn)::text) < 4
      THEN LPAD((COALESCE(em.max_no, 0) + t.rn)::text, 4, '0')
    ELSE (COALESCE(em.max_no, 0) + t.rn)::text
  END
FROM to_number t
LEFT JOIN existing_max em
  ON em.doc_type = t.doc_type
 AND em.gjahr = t.gjahr
WHERE d.id = t.id
  AND d.doc_number IS NULL;

-- 4. Partieller Unique Index für Eindeutigkeit & schnelle Belegnummern-Suche
CREATE UNIQUE INDEX IF NOT EXISTS fin_documents_doc_number_uidx
  ON public.fin_documents (doc_number)
  WHERE doc_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS fin_documents_doc_type_idx
  ON public.fin_documents (doc_type)
  WHERE doc_type IS NOT NULL;

-- 5. Counter-Tabelle für atomare, kollisionsfreie Nummernvergabe
CREATE TABLE IF NOT EXISTS public.doc_number_counters (
  doc_type text NOT NULL,
  gjahr int NOT NULL,
  last_number int NOT NULL DEFAULT 0,
  PRIMARY KEY (doc_type, gjahr)
);

-- RLS aktivieren: Clients benötigen keinen direkten Schreibzugriff,
-- da der BEFORE INSERT-Trigger mit SECURITY DEFINER arbeitet.
ALTER TABLE public.doc_number_counters ENABLE ROW LEVEL SECURITY;

-- 6. Counter-Tabelle auf die höchste bereits vergebene Nummer synchronisieren
INSERT INTO public.doc_number_counters (doc_type, gjahr, last_number)
SELECT
  (REGEXP_MATCH(doc_number, '^([A-Z]{2})-([0-9]{4})-([0-9]+)$'))[1] AS doc_type,
  (REGEXP_MATCH(doc_number, '^([A-Z]{2})-([0-9]{4})-([0-9]+)$'))[2]::int AS gjahr,
  MAX((REGEXP_MATCH(doc_number, '^([A-Z]{2})-([0-9]{4})-([0-9]+)$'))[3]::int) AS last_number
FROM public.fin_documents
WHERE doc_number IS NOT NULL
  AND doc_number ~ '^[A-Z]{2}-[0-9]{4}-[0-9]+$'
GROUP BY 1, 2
ON CONFLICT (doc_type, gjahr) DO UPDATE
  SET last_number = GREATEST(public.doc_number_counters.last_number, EXCLUDED.last_number);

-- 7. Trigger-Funktion (SECURITY DEFINER + sicherer search_path für RLS-Sicherheit)
CREATE OR REPLACE FUNCTION public.fin_documents_assign_doc_number()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_doc_type text;
  v_gjahr int;
  v_next_no int;
BEGIN
  -- 7a. doc_type ermitteln (falls beim INSERT leer: Heuristik über NEW.*, Fallback 'MA')
  v_doc_type := NULLIF(UPPER(BTRIM(COALESCE(NEW.doc_type, ''))), '');
  IF v_doc_type IS NULL THEN
    v_doc_type := CASE
      WHEN LOWER(COALESCE(NEW.status, '')) = 'reversed'
        OR NEW.reversed_by_doc_id IS NOT NULL
        OR NEW.reversal_of_key IS NOT NULL
        OR LOWER(COALESCE(NEW.source, '')) = 'reversal'
        THEN 'ST'
      WHEN LOWER(COALESCE(NEW.source, '')) IN ('ember_receipt', 'invoice')
        OR NEW.ember_receipt_id IS NOT NULL
        THEN 'RE'
      WHEN LOWER(COALESCE(NEW.source, '')) IN ('manual_clearing_diff', 'transfer', 'clearing')
        THEN 'UM'
      WHEN LOWER(COALESCE(NEW.source, '')) IN ('asset', 'depreciation', 'fin_assets', 'afa')
        THEN 'AB'
      WHEN LOWER(COALESCE(NEW.source, '')) IN ('bank_import', 'csv', 'paypal', 'dkb')
        THEN 'BK'
      ELSE 'MA'
    END;
    NEW.doc_type := v_doc_type;
  ELSE
    NEW.doc_type := v_doc_type;
  END IF;

  -- 7b. Bereits explizit gesetzte Belegnummer niemals überschreiben
  IF NEW.doc_number IS NOT NULL AND BTRIM(NEW.doc_number) <> '' THEN
    RETURN NEW;
  END IF;

  -- 7c. Geschäftsjahr aus Buchungsdatum bestimmen (Fallback: aktuelles Jahr)
  v_gjahr := EXTRACT(YEAR FROM COALESCE(NEW.posting_date, NEW.doc_date, CURRENT_DATE))::int;

  -- 7d. Atomarer Zähler-Inkrement (kollisionsfrei auch bei parallelen Imports)
  INSERT INTO public.doc_number_counters (doc_type, gjahr, last_number)
  VALUES (v_doc_type, v_gjahr, 1)
  ON CONFLICT (doc_type, gjahr) DO UPDATE
    SET last_number = public.doc_number_counters.last_number + 1
  RETURNING last_number INTO v_next_no;

  -- 7e. Nummer formatieren (mindestens 4-stellig, kein Abschneiden bei >= 10000)
  NEW.doc_number := v_doc_type || '-' || v_gjahr::text || '-' ||
    CASE
      WHEN LENGTH(v_next_no::text) < 4 THEN LPAD(v_next_no::text, 4, '0')
      ELSE v_next_no::text
    END;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_fin_documents_assign_doc_number ON public.fin_documents;
CREATE TRIGGER trg_fin_documents_assign_doc_number
  BEFORE INSERT ON public.fin_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.fin_documents_assign_doc_number();

-- PostgREST-Schema-Cache aktualisieren
NOTIFY pgrst, 'reload schema';

COMMIT;


-- =============================================================================
-- TEIL 8: VERIFIZIERUNG (nach dem Lauf als SELECT prüfen)
-- =============================================================================
/*
-- 8a. Verteilung je (doc_type, gjahr) vs. Counter-Tabelle
WITH doc_stats AS (
  SELECT
    doc_type,
    (REGEXP_MATCH(doc_number, '^[A-Z]{2}-([0-9]{4})-([0-9]+)$'))[1]::int AS gjahr,
    COUNT(*) AS anzahl_belege,
    MAX((REGEXP_MATCH(doc_number, '^[A-Z]{2}-([0-9]{4})-([0-9]+)$'))[2]::int) AS max_nr
  FROM public.fin_documents
  WHERE doc_number IS NOT NULL
  GROUP BY 1, 2
)
SELECT
  s.doc_type,
  s.gjahr,
  s.anzahl_belege,
  s.max_nr,
  c.last_number AS counter_wert,
  (s.max_nr = c.last_number) AS counter_ok
FROM doc_stats s
LEFT JOIN public.doc_number_counters c
  ON c.doc_type = s.doc_type AND c.gjahr = s.gjahr
ORDER BY s.gjahr DESC, s.doc_type ASC;

-- 8b. Duplikat-Check (muss 0 Zeilen liefern)
SELECT doc_number, COUNT(*)
FROM public.fin_documents
WHERE doc_number IS NOT NULL
GROUP BY doc_number
HAVING COUNT(*) > 1;
*/


-- =============================================================================
-- TEIL 9: ROLLBACK-SQL (auskommentiert) – für Korrekturen an der Heuristik
-- Entfernt den Trigger temporär, setzt doc_type/doc_number auf NULL zurück und
-- leert die Counter-Tabelle, damit die korrigierte Heuristik sauber neu laufen kann.
-- =============================================================================
/*
BEGIN;

-- 1. Trigger temporär entfernen, um Seiteneffekte zu vermeiden
DROP TRIGGER IF EXISTS trg_fin_documents_assign_doc_number ON public.fin_documents;

-- 2. Backfill-Werte zurücksetzen (optional mit WHERE-Filter einschränken, z. B.
--    AND posting_date >= DATE '2026-01-01' oder AND created_at >= TIMESTAMPTZ '...')
UPDATE public.fin_documents
SET
  doc_type = NULL,
  doc_number = NULL
WHERE doc_number IS NOT NULL
   OR doc_type IS NOT NULL;

-- 3. Counter-Tabelle vollständig leeren
TRUNCATE TABLE public.doc_number_counters;

-- 4. Optional: Trigger-Funktion ebenfalls entfernen (nur falls kompletter Rückbau gewünscht)
-- DROP FUNCTION IF EXISTS public.fin_documents_assign_doc_number();

NOTIFY pgrst, 'reload schema';

COMMIT;
*/
