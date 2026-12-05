-- Kassenbon-Positionen (Artikelzeilen) aus Amber/Ember zu einem Stash-Beleg (nur Anzeige, keine Buchungswirkung).
-- Im Supabase SQL-Editor ausführen. Idempotent. Amber schreibt die Zeilen beim Buchen ("Ins Finance-Modul buchen");
-- Stash zeigt sie im Beleg-Dialog (Quelle ember_receipt) schreibgeschützt an.
-- Bei Umbuchung/Split (Storno & Neu) wandern die Zeilen auf den neuen Beleg (LedgerService.reclassifyOrSplitDocument).

create table if not exists fin_receipt_lines (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null default auth.uid() references auth.users on delete cascade,
  document_id      uuid not null references fin_documents(id) on delete cascade,
  line_no          int  not null,
  raw_name         text not null default '',   -- Text auf dem Bon
  name             text not null default '',   -- normalisierter Artikelname
  quantity         numeric(12,3),
  unit             text,
  total_price      numeric(14,2) not null default 0,  -- nach Rabatt; Pfand-Rückgabe/Rabatte negativ
  category         text,
  consumption_type text,
  unique (document_id, line_no)
);
create index if not exists fin_receipt_lines_doc_idx on fin_receipt_lines (document_id);

alter table fin_receipt_lines enable row level security;
drop policy if exists own_rows on fin_receipt_lines;
create policy own_rows on fin_receipt_lines for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

grant select, insert, update, delete on fin_receipt_lines to authenticated;
notify pgrst, 'reload schema';
