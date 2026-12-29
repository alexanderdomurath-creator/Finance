-- =============================================================================
-- Sichere Bereinigung wirklich verwaister ST-Belege (ohne raw_hash / dms_ref / FK)
-- Datei: supabase/delete-orphan-st-dry-run.sql
--
-- Prüft optional vorhandene Nebentabellen dynamisch via to_regclass(),
-- sodass fehlende Tabellen (z. B. fin_document_links) keinen Fehler auslösen.
--
-- Ausführung im Supabase SQL-Editor:
--   1. TEIL 1 (Vorschau) markieren & ausführen (endet mit SELECT, kein DELETE).
--   2. TEIL 2 (Dry-Run mit ROLLBACK;) markieren & ausführen.
--   3. Nur wenn aktive_belege_nachher unverändert ist: ROLLBACK; -> COMMIT;.
-- =============================================================================

-- =============================================================================
-- TEIL 1: VORSCHAU (nur SELECT-Ergebnis, ändert nichts dauerhaft)
-- =============================================================================
BEGIN;

CREATE TEMP TABLE tmp_orphan_st_preview ON COMMIT DROP AS
SELECT d.id
FROM public.fin_documents d
WHERE UPPER(COALESCE(d.doc_type, '')) = 'ST'
  AND d.status = 'reversed'
  AND d.raw_hash IS NULL
  AND d.dms_ref IS NULL
  AND d.reversed_by_doc_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.fin_documents o
    WHERE o.reversed_by_doc_id = d.id
  );

-- Referenzen aus allen tatsächlich existierenden Nebentabellen ausschließen
DO $$
BEGIN
  IF to_regclass('public.fin_clearing_links') IS NOT NULL THEN
    DELETE FROM tmp_orphan_st_preview t
    USING public.fin_clearing_links c
    WHERE c.open_document_id = t.id OR c.clearing_document_id = t.id;
  END IF;
  IF to_regclass('public.fin_document_links') IS NOT NULL THEN
    DELETE FROM tmp_orphan_st_preview t
    USING public.fin_document_links l
    WHERE l.source_doc_id = t.id OR l.target_doc_id = t.id;
  END IF;
  IF to_regclass('public.fin_invoices') IS NOT NULL THEN
    DELETE FROM tmp_orphan_st_preview t
    USING public.fin_invoices inv
    WHERE inv.document_id = t.id;
  END IF;
  IF to_regclass('public.fin_invoice_clearings') IS NOT NULL THEN
    DELETE FROM tmp_orphan_st_preview t
    USING public.fin_invoice_clearings ic
    WHERE ic.clearing_document_id = t.id OR ic.bank_document_id = t.id;
  END IF;
  IF to_regclass('public.fin_receipt_lines') IS NOT NULL THEN
    DELETE FROM tmp_orphan_st_preview t
    USING public.fin_receipt_lines rl
    WHERE rl.document_id = t.id;
  END IF;
  IF to_regclass('public.fin_payslips') IS NOT NULL THEN
    DELETE FROM tmp_orphan_st_preview t
    USING public.fin_payslips ps
    WHERE ps.matched_document_id = t.id;
  END IF;
  IF to_regclass('public.fin_real_assets') IS NOT NULL THEN
    DELETE FROM tmp_orphan_st_preview t
    USING public.fin_real_assets ra
    WHERE ra.linked_transaction_id = t.id;
  END IF;
END $$;

SELECT
  COUNT(*) AS loeschbare_st_belege,
  (SELECT COUNT(*) FROM public.fin_document_items i JOIN tmp_orphan_st_preview t ON t.id = i.document_id) AS loeschbare_positionen
FROM tmp_orphan_st_preview;

COMMIT; -- Commit gibt nur die temporäre Tabelle wieder frei; keine Produktivdaten geändert!


-- =============================================================================
-- TEIL 2: DRY-RUN-LÖSCHUNG (standardmäßig ROLLBACK!)
-- Zum Anzeigen der Kontrollzeilen BEGIN bis vor ROLLBACK; markieren & ausführen.
-- =============================================================================
BEGIN;

CREATE TEMP TABLE tmp_orphan_st_ids ON COMMIT DROP AS
SELECT d.id
FROM public.fin_documents d
WHERE UPPER(COALESCE(d.doc_type, '')) = 'ST'
  AND d.status = 'reversed'
  AND d.raw_hash IS NULL
  AND d.dms_ref IS NULL
  AND d.reversed_by_doc_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.fin_documents o
    WHERE o.reversed_by_doc_id = d.id
  );

DO $$
BEGIN
  IF to_regclass('public.fin_clearing_links') IS NOT NULL THEN
    DELETE FROM tmp_orphan_st_ids t
    USING public.fin_clearing_links c
    WHERE c.open_document_id = t.id OR c.clearing_document_id = t.id;
  END IF;
  IF to_regclass('public.fin_document_links') IS NOT NULL THEN
    DELETE FROM tmp_orphan_st_ids t
    USING public.fin_document_links l
    WHERE l.source_doc_id = t.id OR l.target_doc_id = t.id;
  END IF;
  IF to_regclass('public.fin_invoices') IS NOT NULL THEN
    DELETE FROM tmp_orphan_st_ids t
    USING public.fin_invoices inv
    WHERE inv.document_id = t.id;
  END IF;
  IF to_regclass('public.fin_invoice_clearings') IS NOT NULL THEN
    DELETE FROM tmp_orphan_st_ids t
    USING public.fin_invoice_clearings ic
    WHERE ic.clearing_document_id = t.id OR ic.bank_document_id = t.id;
  END IF;
  IF to_regclass('public.fin_receipt_lines') IS NOT NULL THEN
    DELETE FROM tmp_orphan_st_ids t
    USING public.fin_receipt_lines rl
    WHERE rl.document_id = t.id;
  END IF;
  IF to_regclass('public.fin_payslips') IS NOT NULL THEN
    DELETE FROM tmp_orphan_st_ids t
    USING public.fin_payslips ps
    WHERE ps.matched_document_id = t.id;
  END IF;
  IF to_regclass('public.fin_real_assets') IS NOT NULL THEN
    DELETE FROM tmp_orphan_st_ids t
    USING public.fin_real_assets ra
    WHERE ra.linked_transaction_id = t.id;
  END IF;
END $$;

DELETE FROM public.fin_document_items i
USING tmp_orphan_st_ids t
WHERE i.document_id = t.id;

DELETE FROM public.fin_documents d
USING tmp_orphan_st_ids t
WHERE d.id = t.id;

SELECT
  COUNT(*) AS belege_gesamt_nachher,
  COUNT(*) FILTER (WHERE status <> 'reversed') AS aktive_belege_nachher,
  COUNT(*) FILTER (WHERE UPPER(COALESCE(doc_type, '')) = 'ST') AS st_belege_nachher
FROM public.fin_documents;

-- Standardmäßig sicher zurückrollen! Erst nach Prüfung durch COMMIT; ersetzen.
ROLLBACK;
