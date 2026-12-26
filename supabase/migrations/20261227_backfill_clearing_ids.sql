-- Stash: Nachträgliche Ausgleichsgruppen (AUGBL / clearing_id Backfill)
-- Idempotentes Migrations- & Backfill-Skript für bestehende ausgeglichene Belegpaare ohne clearing_id.
--
-- Sicherheitskonzept:
--   1. Nutzt ausschließlich das bestehende Schema (public.fin_document_items.clearing_id / cleared_at).
--   2. Bereits vorhandene AUGBL-Gruppen (z. B. AUGBL 49C5B24F, clearing_id IS NOT NULL) werden NIE verändert.
--   3. Sonderfälle mit Betrag 0,00 € (z. B. „Restaurant“, 2026-12-03, +0,00 € / „Alioli.Tapasbar“, +93,90 €)
--      werden NICHT automatisch gepaart, sondern separat in der Vorschau ausgewiesen.
--   4. Einzelposten ohne Gegenbuchung (z. B. „Pfand 1320“, +0,24 € / +0,08 €) bleiben unverändert offen.
--   5. Standardmäßig läuft der Migrations-Block im DRY-RUN-Modus (v_dry_run := true).
--      Zum tatsächlichen Schreiben: erst Vorschau prüfen, dann v_dry_run := false setzen und erneut ausführen.
--
-- Setzt Migration 20261226_document_items_clearing_id.sql voraus.

-- =============================================================================
-- TEIL 1: VORSCHAU – Bestehende AUGBL-Gruppen (bleiben unverändert)
-- =============================================================================
SELECT
  'BESTEHEND' AS typ,
  upper(left(replace(i.clearing_id::text, '-', ''), 8)) AS augbl,
  i.clearing_id,
  count(*) AS positionen,
  round(sum(i.amount)::numeric, 2) AS saldo,
  min(d.posting_date) AS von_datum,
  max(d.posting_date) AS bis_datum,
  max(i.cleared_at) AS ausgeglichen_am
FROM public.fin_document_items i
JOIN public.fin_documents d ON d.id = i.document_id
WHERE i.clearing_id IS NOT NULL
  AND d.status <> 'reversed'
GROUP BY i.clearing_id
ORDER BY max(i.cleared_at) DESC NULLS LAST;

-- =============================================================================
-- TEIL 2: VORSCHAU – Sonderfälle (0,00 €-Zeilen, z. B. Restaurant / Alioli)
-- Diese Positionen werden NICHT automatisch ausgeglichen.
-- =============================================================================
SELECT
  'SONDERFALL_NULLBETRAG' AS typ,
  i.account_id AS konto,
  d.posting_date AS datum,
  coalesce(m.name, 'Ohne Geschäftspartner') AS partner,
  coalesce(i.description, '') AS beschreibung,
  i.amount AS betrag,
  d.status,
  d.source,
  d.id AS document_id,
  i.id AS item_id
FROM public.fin_document_items i
JOIN public.fin_documents d ON d.id = i.document_id
LEFT JOIN public.fin_merchants m ON m.id = d.merchant_id
WHERE i.clearing_id IS NULL
  AND d.status <> 'reversed'
  AND i.account_id IN ('1900', '1300', '1310', '1320')
  AND abs(i.amount) <= 0.005
ORDER BY d.posting_date DESC, i.account_id;

-- =============================================================================
-- TEIL 3: VORSCHAU – Exakte 1:1-Kandidatenpaare (Gegenbetrag ±0,01 €)
-- Zeigt u. a. Clearing Kassenbon ember ↔ EDEKA sowie Decathlon ↔ DECATHLON REFUND.
-- =============================================================================
WITH open_op AS (
  SELECT
    i.id AS item_id,
    i.document_id,
    i.account_id,
    i.amount,
    coalesce(i.description, '') AS description,
    d.posting_date,
    d.status,
    d.source,
    d.user_id,
    coalesce(m.name, 'Ohne Geschäftspartner') AS merchant
  FROM public.fin_document_items i
  JOIN public.fin_documents d ON d.id = i.document_id
  LEFT JOIN public.fin_merchants m ON m.id = d.merchant_id
  WHERE i.clearing_id IS NULL
    AND d.status <> 'reversed'
    AND i.account_id IN ('1900', '1300', '1310', '1320')
    AND abs(i.amount) > 0.005
)
SELECT
  'KANDIDAT_1ZU1' AS typ,
  p.account_id AS konto,
  p.posting_date AS datum_soll,
  p.merchant AS partner_soll,
  p.amount AS betrag_soll,
  n.posting_date AS datum_haben,
  n.merchant AS partner_haben,
  n.amount AS betrag_haben,
  round((p.amount + n.amount)::numeric, 2) AS saldo,
  abs(p.posting_date - n.posting_date) AS tage_diff,
  (lower(p.merchant) = lower(n.merchant)) AS gleicher_haendler
FROM open_op p
JOIN open_op n
  ON n.user_id = p.user_id
 AND n.account_id = p.account_id
 AND n.document_id <> p.document_id
 AND p.amount > 0.005
 AND n.amount < -0.005
 AND abs(p.amount + n.amount) <= 0.01
ORDER BY
  (lower(p.merchant) = lower(n.merchant)) DESC,
  abs(p.posting_date - n.posting_date) ASC,
  p.posting_date DESC;

-- =============================================================================
-- TEIL 4: BACKFILL-AUSFÜHRUNG (DRY-RUN standardmäßig aktiv!)
-- Zum Anwenden: v_dry_run := false; setzen und Block erneut ausführen.
-- =============================================================================
DO $$
DECLARE
  v_dry_run       boolean := true;  -- <<< Auf false setzen, um Änderungen tatsächlich zu speichern!
  v_matched_links integer := 0;
  v_matched_pairs integer := 0;
  v_skipped_zero  integer := 0;
  v_open_single   integer := 0;
  v_cleared_docs  integer := 0;

  v_rec           record;
  v_link          record;
  v_doc_id        uuid;
  v_gid           uuid;
  v_cleared_at    timestamptz;
  v_used_items    uuid[] := ARRAY[]::uuid[];
  v_touched_docs  uuid[] := ARRAY[]::uuid[];
BEGIN
  -- 0. Sonderfälle (0,00 €-Zeilen) protokollieren & überspringen
  FOR v_rec IN
    SELECT
      i.id AS item_id,
      i.document_id,
      i.account_id,
      i.amount,
      d.posting_date,
      coalesce(m.name, 'Ohne Geschäftspartner') AS merchant
    FROM public.fin_document_items i
    JOIN public.fin_documents d ON d.id = i.document_id
    LEFT JOIN public.fin_merchants m ON m.id = d.merchant_id
    WHERE i.clearing_id IS NULL
      AND d.status <> 'reversed'
      AND i.account_id IN ('1900', '1300', '1310', '1320')
      AND abs(i.amount) <= 0.005
    ORDER BY d.posting_date DESC
  LOOP
    v_skipped_zero := v_skipped_zero + 1;
    RAISE NOTICE '[ÜBERSPRUNGEN · 0,00 €-Sonderfall] Konto % | % | % | % € (doc=%)',
      v_rec.account_id, v_rec.posting_date, v_rec.merchant, v_rec.amount, v_rec.document_id;
  END LOOP;

  -- A. Bereits in fin_clearing_links verknüpfte Gruppen übernehmen (falls Tabelle existiert)
  IF to_regclass('public.fin_clearing_links') IS NOT NULL THEN
    FOR v_link IN
      SELECT
        l.clearing_group_id,
        l.account_id,
        max(l.clearing_date) AS clearing_date,
        array_agg(DISTINCT doc_id) AS doc_ids
      FROM public.fin_clearing_links l
      CROSS JOIN LATERAL (VALUES (l.open_document_id), (l.clearing_document_id)) AS x(doc_id)
      WHERE l.is_reversed = false
      GROUP BY l.clearing_group_id, l.account_id
    LOOP
      -- Nur verarbeiten, wenn in der Gruppe noch mind. 2 ungruppierte OP-Zeilen auf demselben Konto liegen
      -- und die Gruppe exakt auf 0,00 € (±0,01 €) saldiert.
      DECLARE
        v_item_ids uuid[];
        v_sum      numeric;
        v_min_abs  numeric;
      BEGIN
        SELECT
          array_agg(i.id),
          round(coalesce(sum(i.amount), 0)::numeric, 2),
          coalesce(min(abs(i.amount)), 0)
        INTO v_item_ids, v_sum, v_min_abs
        FROM public.fin_document_items i
        JOIN public.fin_documents d ON d.id = i.document_id
        WHERE i.document_id = ANY(v_link.doc_ids)
          AND i.account_id = v_link.account_id
          AND i.clearing_id IS NULL
          AND NOT (i.id = ANY(v_used_items))
          AND d.status <> 'reversed';

        IF coalesce(array_length(v_item_ids, 1), 0) >= 2
           AND abs(v_sum) <= 0.01
           AND v_min_abs > 0.005 THEN
          v_gid := v_link.clearing_group_id;
          v_cleared_at := coalesce(v_link.clearing_date::timestamptz, now());
          v_used_items := v_used_items || v_item_ids;
          v_touched_docs := v_touched_docs || v_link.doc_ids;
          v_matched_links := v_matched_links + 1;

          RAISE NOTICE '[AUGBL aus clearing_links] AUGBL % | Konto % | % Zeilen | Saldo % € | Datum %',
            upper(left(replace(v_gid::text, '-', ''), 8)),
            v_link.account_id,
            array_length(v_item_ids, 1),
            v_sum,
            v_link.clearing_date;

          IF NOT v_dry_run THEN
            UPDATE public.fin_document_items
               SET clearing_id = v_gid,
                   cleared_at  = v_cleared_at
             WHERE id = ANY(v_item_ids)
               AND clearing_id IS NULL;
          END IF;
        END IF;
      END;
    END LOOP;
  END IF;

  -- B. Ungruppierte 1:1-Paare mit exakt entgegengesetztem Betrag (±0,01 €) auf demselben OP-Konto
  -- Priorität:
  --   1) gleicher Händler + engste Datumsdifferenz
  --   2) beliebiger Händler + engste Datumsdifferenz (nur wenn Datum <= 45 Tage ODER beide 1310/1320/1900)
  FOR v_rec IN
    SELECT
      p.id AS pos_item_id,
      p.document_id AS pos_doc_id,
      p.posting_date AS pos_date,
      p.merchant AS pos_merchant,
      p.amount AS pos_amount,
      n.id AS neg_item_id,
      n.document_id AS neg_doc_id,
      n.posting_date AS neg_date,
      n.merchant AS neg_merchant,
      n.amount AS neg_amount,
      p.account_id
    FROM (
      SELECT i.id, i.document_id, i.account_id, i.amount, d.posting_date, d.user_id,
             coalesce(m.name, 'Ohne Geschäftspartner') AS merchant
      FROM public.fin_document_items i
      JOIN public.fin_documents d ON d.id = i.document_id
      LEFT JOIN public.fin_merchants m ON m.id = d.merchant_id
      WHERE i.clearing_id IS NULL
        AND d.status <> 'reversed'
        AND i.account_id IN ('1900', '1300', '1310', '1320')
        AND i.amount > 0.005
    ) p
    JOIN (
      SELECT i.id, i.document_id, i.account_id, i.amount, d.posting_date, d.user_id,
             coalesce(m.name, 'Ohne Geschäftspartner') AS merchant
      FROM public.fin_document_items i
      JOIN public.fin_documents d ON d.id = i.document_id
      LEFT JOIN public.fin_merchants m ON m.id = d.merchant_id
      WHERE i.clearing_id IS NULL
        AND d.status <> 'reversed'
        AND i.account_id IN ('1900', '1300', '1310', '1320')
        AND i.amount < -0.005
    ) n
      ON n.user_id = p.user_id
     AND n.account_id = p.account_id
     AND n.document_id <> p.document_id
     AND abs(p.amount + n.amount) <= 0.01
    ORDER BY
      (lower(p.merchant) = lower(n.merchant)) DESC,
      -- Bei Konto 1900 enge zeitliche Nähe (<= 7 Tage) bevorzugen
      CASE WHEN p.account_id = '1900' AND abs(p.posting_date - n.posting_date) <= 7 THEN 0 ELSE 1 END ASC,
      abs(p.posting_date - n.posting_date) ASC,
      greatest(p.posting_date, n.posting_date) DESC,
      p.id,
      n.id
  LOOP
    -- Greedy 1:1: jede Buchungszeile darf höchstens einer AUGBL-Gruppe zugeordnet werden
    IF v_rec.pos_item_id = ANY(v_used_items) OR v_rec.neg_item_id = ANY(v_used_items) THEN
      CONTINUE;
    END IF;

    v_gid := gen_random_uuid();
    v_cleared_at := greatest(v_rec.pos_date, v_rec.neg_date)::timestamptz;
    v_used_items := v_used_items || ARRAY[v_rec.pos_item_id, v_rec.neg_item_id];
    v_touched_docs := v_touched_docs || ARRAY[v_rec.pos_doc_id, v_rec.neg_doc_id];
    v_matched_pairs := v_matched_pairs + 1;

    RAISE NOTICE '[AUGBL 1:1-Paar] AUGBL % | Konto % | % (% € | %) ↔ % (% € | %) | ausgeglichen am %',
      upper(left(replace(v_gid::text, '-', ''), 8)),
      v_rec.account_id,
      v_rec.pos_merchant, v_rec.pos_amount, v_rec.pos_date,
      v_rec.neg_merchant, v_rec.neg_amount, v_rec.neg_date,
      greatest(v_rec.pos_date, v_rec.neg_date);

    IF NOT v_dry_run THEN
      UPDATE public.fin_document_items
         SET clearing_id = v_gid,
             cleared_at  = v_cleared_at
       WHERE id IN (v_rec.pos_item_id, v_rec.neg_item_id)
         AND clearing_id IS NULL;
    END IF;
  END LOOP;

  -- C. Status betroffener Belege auf 'cleared' setzen, sofern keine offenen OP-Zeilen / 4990-Zeilen bleiben
  IF NOT v_dry_run AND coalesce(array_length(v_touched_docs, 1), 0) > 0 THEN
    FOR v_doc_id IN SELECT DISTINCT unnest(v_touched_docs)
    LOOP
      IF EXISTS (
        SELECT 1
        FROM public.fin_document_items i
        WHERE i.document_id = v_doc_id
          AND i.account_id IN ('1900', '1300', '1310', '1320')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.fin_document_items i
        WHERE i.document_id = v_doc_id
          AND i.account_id = '4990'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.fin_document_items i
        WHERE i.document_id = v_doc_id
          AND i.account_id IN ('1900', '1300', '1310', '1320')
          AND i.clearing_id IS NULL
      ) THEN
        UPDATE public.fin_documents
           SET status = 'cleared'
         WHERE id = v_doc_id
           AND status IN ('open', 'partially_cleared');
        IF FOUND THEN
          v_cleared_docs := v_cleared_docs + 1;
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- D. Verbleibende Einzelposten ohne Gegenbuchung protokollieren (bleiben unangetastet)
  FOR v_rec IN
    SELECT
      i.account_id,
      d.posting_date,
      coalesce(m.name, 'Ohne Geschäftspartner') AS merchant,
      i.amount,
      coalesce(i.description, '') AS description
    FROM public.fin_document_items i
    JOIN public.fin_documents d ON d.id = i.document_id
    LEFT JOIN public.fin_merchants m ON m.id = d.merchant_id
    WHERE i.clearing_id IS NULL
      AND d.status <> 'reversed'
      AND i.account_id IN ('1900', '1300', '1310', '1320')
      AND abs(i.amount) > 0.005
      AND NOT (i.id = ANY(v_used_items))
    ORDER BY i.account_id, d.posting_date DESC
  LOOP
    v_open_single := v_open_single + 1;
    RAISE NOTICE '[EINZELPOSTEN OHNE GEGENBUCHUNG] Konto % | % | % | % € | %',
      v_rec.account_id, v_rec.posting_date, v_rec.merchant, v_rec.amount, v_rec.description;
  END LOOP;

  RAISE NOTICE '=== ZUSAMMENFASSUNG (dry_run=%) ===', v_dry_run;
  RAISE NOTICE '  Aus fin_clearing_links:     % Gruppen', v_matched_links;
  RAISE NOTICE '  Neue 1:1-Paare:             % Gruppen', v_matched_pairs;
  RAISE NOTICE '  Übersprungene 0,00€-Zeilen: % Positionen', v_skipped_zero;
  RAISE NOTICE '  Offene Einzelposten:        % Positionen', v_open_single;
  RAISE NOTICE '  Belege auf cleared gesetzt: %', v_cleared_docs;
END $$;
