-- =============================================================================
-- Analyse & sichere Dry-Run-Bereinigung für falsch getaggte ST-Belege
-- Datei: supabase/cleanup-st-doc-type-dry-run.sql
--
-- WICHTIG:
--   - KEIN DELETE! Sämtliche Belege, raw_hash-Werte und dms_ref-Verknüpfungen
--     bleiben zu 100 % erhalten.
--   - Aktive Belege (BK/RE/MA/UM mit cleared/open) und deren fin_document_items
--     werden nicht verändert.
--   - Erst TEIL 1 (reine SELECT-Analyse) im Supabase SQL-Editor prüfen.
--   - Danach optional TEIL 2 als Dry-Run (endet mit ROLLBACK!) testen.
--   - Erst wenn alle Verifikationszahlen stimmen, ROLLBACK durch COMMIT ersetzen.
--   - Vorab unbedingt Migration 20261229_fix_st_doc_type_and_guards.sql ausführen.
-- =============================================================================

-- =============================================================================
-- TEIL 1: REINE SELECT-ANALYSE (verändert nichts)
-- =============================================================================

-- 1a. Klassifizierung aller aktuellen ST-Belege
WITH st_docs AS (
  SELECT
    d.id,
    d.doc_number,
    d.doc_type,
    d.status,
    d.source,
    d.raw_hash,
    d.dms_ref,
    d.ember_receipt_id,
    d.reversed_by_doc_id,
    d.reversal_of_key,
    EXISTS (
      SELECT 1 FROM public.fin_documents o
      WHERE o.reversed_by_doc_id = d.id
    ) AS is_referenced_as_reversal,
    EXISTS (
      SELECT 1 FROM public.fin_document_items i
      WHERE i.document_id = d.id AND i.description LIKE 'STORNO%'
    ) AS has_storno_lines
  FROM public.fin_documents d
  WHERE UPPER(COALESCE(d.doc_type, '')) = 'ST'
),
classified AS (
  SELECT
    s.*,
    CASE
      WHEN s.status IN ('open', 'cleared', 'partially_cleared')
        AND (s.raw_hash IS NOT NULL OR s.dms_ref IS NOT NULL OR s.reversed_by_doc_id IS NOT NULL)
        THEN 'C_ANOMALY_ACTIVE_WITH_ST_TAG'
      WHEN (s.raw_hash IS NOT NULL OR s.dms_ref IS NOT NULL OR s.reversed_by_doc_id IS NOT NULL)
        AND NOT s.has_storno_lines
        THEN 'B_MISTAGGED_ORIGINAL'
      WHEN s.is_referenced_as_reversal
        AND s.raw_hash IS NULL
        AND s.dms_ref IS NULL
        AND s.reversed_by_doc_id IS NULL
        THEN 'A_TRUE_REVERSAL_LINKED'
      WHEN s.has_storno_lines
        AND NOT s.is_referenced_as_reversal
        THEN 'D_ORPHAN_TRUE_REVERSAL'
      ELSE 'E_REVIEW_MANUALLY'
    END AS bucket
  FROM st_docs s
)
SELECT
  bucket,
  COUNT(*) AS anzahl,
  COUNT(*) FILTER (WHERE raw_hash IS NOT NULL) AS mit_raw_hash,
  COUNT(*) FILTER (WHERE dms_ref IS NOT NULL) AS mit_dms_ref,
  COUNT(*) FILTER (WHERE reversed_by_doc_id IS NOT NULL) AS mit_reversed_by
FROM classified
GROUP BY bucket
ORDER BY bucket;

-- 1b. Aktuelle ST -> ST-Kanten (Anzahl muss nach Bereinigung 0 sein)
SELECT COUNT(*) AS st_zu_st_kanten
FROM public.fin_documents orig
JOIN public.fin_documents rev ON rev.id = orig.reversed_by_doc_id
WHERE UPPER(COALESCE(orig.doc_type, '')) = 'ST'
  AND UPPER(COALESCE(rev.doc_type, '')) = 'ST';

-- 1c. Detail-Check Beispiel-Anomalie ST-2026-6286
SELECT id, doc_number, doc_type, status, source, raw_hash, dms_ref, reversed_by_doc_id, reversal_of_key
FROM public.fin_documents
WHERE id = 'f3095c6b-d3cb-4e02-ad9c-a0e038e313d5'
   OR doc_number = 'ST-2026-6286';

-- 1d. Doppik-Integrität vor Bereinigung (muss 0 Zeilen liefern)
SELECT i.document_id, ROUND(SUM(i.amount), 2) AS saldo
FROM public.fin_document_items i
GROUP BY i.document_id
HAVING ABS(SUM(i.amount)) > 0.005;


-- =============================================================================
-- TEIL 2: DRY-RUN-KORREKTUR (BEGIN ... ROLLBACK)
-- Reklassifiziert NUR den doc_type falsch getaggter Original-/Reclass-Belege
-- (und markiert echte Stornobelege sauber mit source = 'reversal').
-- KEIN DELETE, KEIN Verlust von raw_hash oder dms_ref, KEINE Änderung an Positionen.
-- =============================================================================
BEGIN;

-- 2a. Falsch als ST getaggte Original-/Reclass-Belege auf ihren echten doc_type korrigieren
--     (erkennbar an raw_hash, dms_ref oder reversed_by_doc_id, ohne STORNO:-Positionen)
WITH mistagged AS (
  SELECT
    d.id,
    CASE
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
        OR d.raw_hash ~ '^[0-9a-f]{64}$'
        OR d.raw_hash LIKE 'reclass:%'
        THEN 'BK'
      ELSE 'MA'
    END AS target_doc_type
  FROM public.fin_documents d
  WHERE UPPER(COALESCE(d.doc_type, '')) = 'ST'
    AND d.reversal_of_key IS NULL
    AND LOWER(COALESCE(d.source, '')) <> 'reversal'
    AND (
      d.raw_hash IS NOT NULL
      OR d.dms_ref IS NOT NULL
      OR d.reversed_by_doc_id IS NOT NULL
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.fin_document_items i
      WHERE i.document_id = d.id AND i.description LIKE 'STORNO%'
    )
)
UPDATE public.fin_documents d
SET doc_type = m.target_doc_type
FROM mistagged m
WHERE d.id = m.id;

-- 2b. Echte referenzierte Storno-Gegenbelege sauber über reversal_of_key verknüpfen
--     (source bleibt unverändert, damit fin_documents_source_check nie verletzt wird)
UPDATE public.fin_documents rev
SET reversal_of_key = orig.id::text
FROM public.fin_documents orig
WHERE orig.reversed_by_doc_id = rev.id
  AND UPPER(COALESCE(rev.doc_type, '')) = 'ST'
  AND rev.raw_hash IS NULL
  AND rev.dms_ref IS NULL
  AND rev.reversed_by_doc_id IS NULL
  AND rev.reversal_of_key IS NULL;

-- 2c. Verifikation INNERHALB der Transaktion (vor ROLLBACK/COMMIT)
SELECT
  COUNT(*) FILTER (WHERE UPPER(COALESCE(doc_type, '')) = 'ST') AS st_gesamt_nachher,
  COUNT(*) FILTER (WHERE UPPER(COALESCE(doc_type, '')) = 'ST' AND raw_hash IS NOT NULL) AS st_mit_raw_hash_nachher,
  COUNT(*) FILTER (WHERE UPPER(COALESCE(doc_type, '')) = 'ST' AND dms_ref IS NOT NULL) AS st_mit_dms_ref_nachher,
  COUNT(*) FILTER (WHERE UPPER(COALESCE(doc_type, '')) = 'ST' AND reversed_by_doc_id IS NOT NULL) AS st_mit_reversed_by_nachher
FROM public.fin_documents;

SELECT COUNT(*) AS st_zu_st_kanten_nachher
FROM public.fin_documents orig
JOIN public.fin_documents rev ON rev.id = orig.reversed_by_doc_id
WHERE UPPER(COALESCE(orig.doc_type, '')) = 'ST'
  AND UPPER(COALESCE(rev.doc_type, '')) = 'ST';

SELECT i.document_id, ROUND(SUM(i.amount), 2) AS saldo
FROM public.fin_document_items i
GROUP BY i.document_id
HAVING ABS(SUM(i.amount)) > 0.005;

-- Standardmäßig sicher zurückrollen! Erst nach manueller Prüfung durch COMMIT; ersetzen.
ROLLBACK;
