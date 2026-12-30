#!/usr/bin/env node
// scripts/import-google-timeline.js
// Erzeugt aus einer Google-Timeline-JSON-Datei (semanticSegments) ein idempotentes
// Supabase-SQL-Importskript für public.carbon_ledger (inkl. Option A: train_ticket-Bereinigung).
//
// Beispiel:
//   node scripts/import-google-timeline.js \
//     --file "g:\Meine Ablage\Stash\Timelinepoco.json" \
//     --from 2023-01-01 --to 2025-12-31 \
//     --delete-train-tickets \
//     --out-sql "scripts/out/timeline-2023-2025.sql"

'use strict';

const fs = require('fs');
const path = require('path');
const TC = require(path.join(__dirname, '..', 'timelineCarbon.js'));

function parseArgs(argv) {
  const out = {
    file: '',
    from: '2023-01-01',
    to: '2025-12-31',
    sourceSystem: 'google_timeline',
    occupants: 1,
    includeZero: false,
    deleteTrainTickets: false,
    outSql: '',
    userId: '',
    costObjectId: ''
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--file') out.file = argv[++i] || '';
    else if (a === '--from') out.from = argv[++i] || out.from;
    else if (a === '--to') out.to = argv[++i] || out.to;
    else if (a === '--source-system') out.sourceSystem = argv[++i] || out.sourceSystem;
    else if (a === '--occupants') out.occupants = Math.max(1, Math.floor(Number(argv[++i]) || 1));
    else if (a === '--include-zero') out.includeZero = true;
    else if (a === '--delete-train-tickets') out.deleteTrainTickets = true;
    else if (a === '--out-sql') out.outSql = argv[++i] || '';
    else if (a === '--user-id') out.userId = argv[++i] || '';
    else if (a === '--cost-object-id') out.costObjectId = argv[++i] || '';
  }
  return out;
}

function sqlStr(v) {
  return "'" + String(v ?? '').replace(/'/g, "''") + "'";
}

function buildSql(rows, opts, summary) {
  const lines = [];
  lines.push('-- ==========================================================================');
  lines.push(`-- Idempotenter Google-Timeline-Import für public.carbon_ledger`);
  lines.push(`-- Zeitraum: ${opts.from} bis ${opts.to}`);
  lines.push(`-- Quelle:   ${opts.sourceSystem} (nur ${opts.includeZero ? 'alle' : 'motorisierte'} Fahrten)`);
  lines.push(`-- Zeilen:   ${rows.length} (PKW-Personenteiler: ${opts.occupants})`);
  lines.push('-- ==========================================================================');
  lines.push('');
  lines.push('BEGIN;');
  lines.push('');

  if (opts.deleteTrainTickets) {
    lines.push('-- Option A: Überlappende ausgabenbasierte finance_import train_ticket entfernen');
    lines.push(`DELETE FROM public.carbon_ledger`);
    lines.push(`WHERE source_system = 'finance_import'`);
    lines.push(`  AND activity_type = 'train_ticket'`);
    lines.push(`  AND booking_date BETWEEN ${sqlStr(opts.from)} AND ${sqlStr(opts.to)};`);
    lines.push('');
  }

  lines.push('-- Sicherstellen, dass source_system = google_timeline erlaubt ist');
  lines.push('DO $$');
  lines.push('DECLARE');
  lines.push('  v_constraint text;');
  lines.push('  v_user_id uuid;');
  lines.push('  v_cost_object_id uuid;');
  lines.push('  v_inserted int := 0;');
  lines.push('BEGIN');
  lines.push('  SELECT c.conname INTO v_constraint');
  lines.push('  FROM pg_constraint c');
  lines.push('  JOIN pg_class t ON t.oid = c.conrelid');
  lines.push('  JOIN pg_namespace n ON n.oid = t.relnamespace');
  lines.push("  WHERE n.nspname = 'public' AND t.relname = 'carbon_ledger' AND c.contype = 'c'");
  lines.push("    AND pg_get_constraintdef(c.oid) ILIKE '%source_system%';");
  lines.push('  IF v_constraint IS NOT NULL THEN');
  lines.push("    EXECUTE format('ALTER TABLE public.carbon_ledger DROP CONSTRAINT %I', v_constraint);");
  lines.push('  END IF;');
  lines.push('  ALTER TABLE public.carbon_ledger');
  lines.push('    ADD CONSTRAINT carbon_ledger_source_system_check');
  lines.push("    CHECK (source_system IN ('amber_inventory','finance_import','manual_travel','google_timeline','reconciliation'));");
  lines.push('');

  if (opts.userId) {
    lines.push(`  v_user_id := ${sqlStr(opts.userId)}::uuid;`);
  } else {
    lines.push('  -- Ermittelt den bestehenden Benutzer aus fin_cost_objects / carbon_ledger');
    lines.push('  SELECT user_id INTO v_user_id FROM public.carbon_ledger ORDER BY created_at DESC LIMIT 1;');
    lines.push('  IF v_user_id IS NULL THEN');
    lines.push("    SELECT user_id INTO v_user_id FROM public.fin_cost_objects WHERE type = 'COST_CENTER' LIMIT 1;");
    lines.push('  END IF;');
    lines.push("  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Kein user_id gefunden. Bitte explizit setzen.'; END IF;");
  }

  if (opts.costObjectId) {
    lines.push(`  v_cost_object_id := ${sqlStr(opts.costObjectId)}::uuid;`);
  } else {
    lines.push('  -- Standard-Kostenstelle 1200 (Mobilität), sonst default_sector = mobility');
    lines.push('  SELECT id INTO v_cost_object_id');
    lines.push('  FROM public.fin_cost_objects');
    lines.push("  WHERE user_id = v_user_id AND type = 'COST_CENTER' AND status <> 'CLOSED'");
    lines.push("    AND (code ~* '^1200\\b' OR default_sector = 'mobility')");
    lines.push("  ORDER BY (code ~* '^1200\\b') DESC, code ASC");
    lines.push('  LIMIT 1;');
    lines.push("  IF v_cost_object_id IS NULL THEN RAISE EXCEPTION 'Keine aktive Kostenstelle Mobilität (1200) gefunden.'; END IF;");
  }

  lines.push('');
  lines.push(`  -- Idempotenter Insert (${rows.length} Fahrten, Duplikate werden übersprungen)`);
  lines.push('  INSERT INTO public.carbon_ledger (');
  lines.push('    user_id, booking_date, sector, cost_object_id, activity_type,');
  lines.push('    quantity, unit, co2e_kg, is_offset_or_feedin, status,');
  lines.push('    source_system, source_ref_id, notes');
  lines.push('  )');
  lines.push('  SELECT');
  lines.push('    v_user_id, v.booking_date::date, v.sector, v_cost_object_id, v.activity_type,');
  lines.push('    v.quantity::numeric(14,4), v.unit, v.co2e_kg::numeric(14,4), false, v.status,');
  lines.push('    v.source_system, v.source_ref_id, v.notes');
  lines.push('  FROM (VALUES');

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const sep = i === rows.length - 1 ? '' : ',';
    lines.push(
      `    (${sqlStr(r.booking_date)}, ${sqlStr(r.sector)}, ${sqlStr(r.activity_type)}, ` +
      `${r.quantity.toFixed(4)}, ${sqlStr(r.unit)}, ${r.co2e_kg.toFixed(4)}, ` +
      `${sqlStr(r.status)}, ${sqlStr(r.source_system)}, ${sqlStr(r.source_ref_id)}, ${sqlStr(r.notes)})${sep}`
    );
  }

  lines.push('  ) AS v(booking_date, sector, activity_type, quantity, unit, co2e_kg, status, source_system, source_ref_id, notes)');
  lines.push('  ON CONFLICT (user_id, source_system, source_ref_id) WHERE source_ref_id IS NOT NULL DO NOTHING;');
  lines.push('');
  lines.push('  GET DIAGNOSTICS v_inserted = ROW_COUNT;');
  lines.push("  RAISE NOTICE 'Google-Timeline-Import abgeschlossen: % neue Zeilen eingefügt.', v_inserted;");
  lines.push('END $$;');
  lines.push('');
  lines.push('COMMIT;');
  lines.push('');
  lines.push('-- Verifikation nach dem Import:');
  lines.push('SELECT');
  lines.push('  extract(year from booking_date)::int AS jahr,');
  lines.push('  source_system,');
  lines.push('  activity_type,');
  lines.push('  count(*) AS anzahl,');
  lines.push('  round(sum(quantity), 2) AS summe_menge,');
  lines.push('  round(sum(co2e_kg), 2) AS summe_co2e_kg');
  lines.push('FROM public.carbon_ledger');
  lines.push(`WHERE booking_date BETWEEN ${sqlStr(opts.from)} AND ${sqlStr(opts.to)}`);
  lines.push('GROUP BY 1, 2, 3');
  lines.push('ORDER BY 1, 2, 3;');
  lines.push('');
  lines.push(`-- Erwartete Summen aus Dry-Run: ${JSON.stringify(summary)}`);
  lines.push('');

  return lines.join('\n');
}

async function main() {
  const opts = parseArgs(process.argv);
  if (!opts.file) {
    console.error('Verwendung: node scripts/import-google-timeline.js --file <Timeline.json> [--from 2023-01-01] [--to 2025-12-31] [--delete-train-tickets] [--out-sql <pfad.sql>]');
    process.exit(1);
  }
  if (!fs.existsSync(opts.file)) {
    console.error('Datei nicht gefunden:', opts.file);
    process.exit(2);
  }

  const raw = fs.readFileSync(opts.file, 'utf8');
  const { trips, stats } = await TC.parseGoogleTimelineJson(raw);
  const filtered = TC.filterTrips(trips, {
    dateFrom: opts.from,
    dateTo: opts.to,
    includeZeroEmission: opts.includeZero
  });

  const seen = new Set();
  const rows = [];
  let dupCount = 0;
  const byYear = {};

  for (const t of filtered) {
    if (seen.has(t.dedupeKey)) {
      dupCount++;
      continue;
    }
    seen.add(t.dedupeKey);
    const row = TC.buildCarbonLedgerRow(t, {
      costObjectId: '__RESOLVED_IN_SQL__',
      factors: [],
      occupants: opts.occupants,
      sourceSystem: opts.sourceSystem
    });
    rows.push(row);
    const y = row.booking_date.slice(0, 4);
    if (!byYear[y]) byYear[y] = { count: 0, km: 0, co2eKg: 0 };
    byYear[y].count++;
    byYear[y].km = Math.round((byYear[y].km + row.quantity) * 100) / 100;
    byYear[y].co2eKg = Math.round((byYear[y].co2eKg + row.co2e_kg) * 100) / 100;
  }

  console.log('Parse-Stats:', JSON.stringify(stats));
  console.log(`Filter: ${opts.from} bis ${opts.to} | includeZero=${opts.includeZero} | source_system=${opts.sourceSystem}`);
  console.log(`Exportiert: ${rows.length} Zeilen | Interne Duplikate übersprungen: ${dupCount}`);
  console.log('Jahressummen:', JSON.stringify(byYear, null, 2));

  if (opts.outSql) {
    fs.mkdirSync(path.dirname(path.resolve(opts.outSql)), { recursive: true });
    const sql = buildSql(rows, opts, byYear);
    fs.writeFileSync(opts.outSql, sql, 'utf8');
    console.log('SQL-Skript geschrieben:', path.resolve(opts.outSql));
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
