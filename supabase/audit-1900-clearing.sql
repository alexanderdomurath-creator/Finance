-- Read-only Audit für Dashboard-Card "KLÄRUNGSPOSTEN" (Konto 1900)
-- Im Supabase SQL-Editor ausführen. Verändert KEINE Daten.

-- 1) Vergleich: alte Dashboard-Zählmenge (ohne status / clearing_id) vs. abgestimmte offene Zählmenge
WITH doc_1900 AS (
  SELECT
    d.id,
    d.doc_number,
    d.posting_date,
    d.source,
    d.status,
    CASE
      WHEN bool_and(i.clearing_id IS NOT NULL) THEN 'ALL_CLEARED'
      WHEN bool_or(i.clearing_id IS NOT NULL) THEN 'PARTIAL'
      ELSE 'IS_NULL'
    END AS clearing_state,
    MIN(i.clearing_id::text) AS clearing_id,
    ROUND(SUM(i.amount), 2) AS amount_1900,
    ROUND(SUM(CASE WHEN i.clearing_id IS NULL THEN i.amount ELSE 0 END), 2) AS open_amount_1900
  FROM public.fin_documents d
  JOIN public.fin_document_items i ON i.document_id = d.id
  WHERE d.status <> 'reversed'
    AND d.reversed_by_doc_id IS NULL
    AND i.account_id = '1900'
  GROUP BY d.id, d.doc_number, d.posting_date, d.source, d.status
  HAVING ABS(SUM(i.amount)) >= 0.005
)
SELECT
  'legacy_dashboard_1900' AS metric,
  COUNT(*) AS doc_count,
  ROUND(SUM(amount_1900), 2) AS total_amount
FROM doc_1900
UNION ALL
SELECT
  'aligned_open_1900' AS metric,
  COUNT(*) AS doc_count,
  ROUND(SUM(open_amount_1900), 2) AS total_amount
FROM doc_1900
WHERE clearing_state <> 'ALL_CLEARED'
  AND (status IN ('open', 'partially_cleared') OR source = 'manual_clearing_diff')
  AND ABS(open_amount_1900) >= 0.005;

-- 2) Verteilung nach source, status und clearing_id IS NULL
WITH doc_1900 AS (
  SELECT
    d.id,
    d.source,
    d.status,
    bool_and(i.clearing_id IS NULL) AS clearing_id_is_null,
    ROUND(SUM(i.amount), 2) AS amount_1900
  FROM public.fin_documents d
  JOIN public.fin_document_items i ON i.document_id = d.id
  WHERE d.status <> 'reversed'
    AND d.reversed_by_doc_id IS NULL
    AND i.account_id = '1900'
  GROUP BY d.id, d.source, d.status
  HAVING ABS(SUM(i.amount)) >= 0.005
)
SELECT
  source,
  status,
  clearing_id_is_null,
  COUNT(*) AS doc_count,
  ROUND(SUM(amount_1900), 2) AS sum_amount
FROM doc_1900
GROUP BY source, status, clearing_id_is_null
ORDER BY doc_count DESC, source, status;

-- 3) Einzelnachweis aller gezählten 1900-Belege
SELECT
  d.doc_number,
  d.posting_date,
  d.source,
  d.status,
  MIN(i.clearing_id::text) AS clearing_id,
  ROUND(SUM(i.amount), 2) AS amount,
  m.name AS merchant
FROM public.fin_documents d
JOIN public.fin_document_items i ON i.document_id = d.id
LEFT JOIN public.fin_merchants m ON m.id = d.merchant_id
WHERE d.status <> 'reversed'
  AND d.reversed_by_doc_id IS NULL
  AND i.account_id = '1900'
GROUP BY d.id, d.doc_number, d.posting_date, d.source, d.status, m.name
HAVING ABS(SUM(i.amount)) >= 0.005
ORDER BY d.posting_date DESC, d.doc_number;
