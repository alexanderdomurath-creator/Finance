-- Finance: Schema für das gemeinsame Supabase-Projekt (Fuel & Flow nutzt weiterhin nur public.fuel_sync).
-- Ausführen im Supabase SQL-Editor. Idempotent angelegt (if not exists), Policies werden neu gesetzt.
-- Alle Tabellen: user_id = auth.uid() (Supabase Auth, E-Mail/Passwort), RLS strikt pro Nutzer.

-- gen_random_uuid() ist in Postgres >= 13 eingebaut, keine Extension nötig.

-- ---------- Konten ----------
-- giro/card/cash = Zahlungskonten, depot = Wertpapierdepot.
-- Trade Republic = zwei Konten: "TR Verrechnung" (giro) + "TR Depot" (depot).
create table if not exists fin_accounts (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  name        text not null,
  type        text not null check (type in ('giro','card','cash','depot')),
  institution text,                       -- 'DKB', 'Trade Republic', ...
  profile     text,                       -- Import-Profil, siehe profiles in parse.js
  closed_at   date,                       -- z. B. TR-Depot nach Übertrag zur DKB
  created_at  timestamptz not null default now()
);

-- ---------- Kategorien (2 Ebenen) ----------
create table if not exists fin_categories (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  parent_id  uuid references fin_categories(id) on delete cascade,
  name       text not null,
  kind       text not null default 'expense' check (kind in ('income','expense','saving','transfer')),
  sort       int  not null default 0
);

create table if not exists fin_category_rules (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  pattern     text not null,
  match_field text not null default 'any' check (match_field in ('counterparty','purpose','any')),
  is_regex    boolean not null default false,
  category_id uuid not null references fin_categories(id) on delete cascade,
  priority    int not null default 100
);

-- ---------- Buchungen (unveränderlicher Beleg) ----------
create table if not exists fin_transactions (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null default auth.uid() references auth.users on delete cascade,
  account_id       uuid not null references fin_accounts(id) on delete cascade,
  booking_date     date not null,
  amount           numeric(14,2) not null,
  counterparty     text not null default '',
  purpose          text not null default '',
  raw_hash         text not null,
  is_transfer      boolean not null default false,   -- interne Umbuchung: zählt nicht als Einnahme/Ausgabe
  transfer_pair_id uuid,                              -- gleiche ID bei beiden Seiten einer Umbuchung
  category_id      uuid references fin_categories(id) on delete set null,
  created_at       timestamptz not null default now(),
  unique (user_id, raw_hash)
);
create index if not exists fin_tx_date_idx on fin_transactions (user_id, booking_date desc);
create index if not exists fin_tx_acc_idx  on fin_transactions (account_id, booking_date);

-- Aufteilung einer Buchung in 1..n Kategoriezeilen (Summe der Splits = amount; wird in der App geprüft)
create table if not exists fin_transaction_splits (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users on delete cascade,
  transaction_id uuid not null references fin_transactions(id) on delete cascade,
  category_id    uuid references fin_categories(id) on delete set null,
  amount         numeric(14,2) not null,
  note           text
);

-- ---------- Fuel-&-Flow-Bons (aus fuel_sync.payload.purchases gelesen, hier gecacht) ----------
create table if not exists fin_receipts (
  id                 text not null,                   -- purchases[].id aus Fuel & Flow
  user_id            uuid not null default auth.uid() references auth.users on delete cascade,
  receipt_date       date not null,
  merchant           text not null default '',
  total_amount       numeric(14,2) not null,
  split_json         jsonb,                           -- { stockFood, directFood, nonFood, totalAmount }
  items_json         jsonb,
  fin_transaction_id uuid references fin_transactions(id) on delete set null,
  primary key (user_id, id)
);

-- ---------- Wertpapiere ----------
create table if not exists fin_instruments (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  isin    text not null,
  name    text,
  primary key (user_id, isin)
);

-- quantity ist VORZEICHENBEHAFTET: buy/transfer_in/savings_plan > 0, sell/transfer_out < 0.
-- amount = Geldfluss aus Depotsicht des Verrechnungskontos (Kauf negativ, Verkauf/Dividende positiv).
-- transfer_in/out (Depotübertrag TR -> DKB) sind KEIN Kauf/Verkauf: Stückzahl wandert, Cashflow = 0.
create table if not exists fin_depot_events (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null default auth.uid() references auth.users on delete cascade,
  account_id       uuid not null references fin_accounts(id) on delete cascade,
  isin             text not null,
  event_date       date not null,
  kind             text not null check (kind in ('buy','sell','dividend','fee','tax','transfer_in','transfer_out')),
  quantity         numeric(18,6) not null default 0,
  amount           numeric(14,2) not null default 0,
  fee              numeric(14,2) not null default 0,
  tax              numeric(14,2) not null default 0,
  raw_hash         text not null,
  transfer_pair_id uuid,
  created_at       timestamptz not null default now(),
  unique (user_id, raw_hash)
);
create index if not exists fin_depot_ev_idx on fin_depot_events (user_id, isin, event_date);

-- Kurse: vorerst manuell gepflegt (oder später per Abruf).
create table if not exists fin_prices (
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  isin       text not null,
  price_date date not null,
  price      numeric(14,4) not null,
  primary key (user_id, isin, price_date)
);

-- Bestände pro Depot/ISIN (security_invoker: RLS der Basistabelle greift, Postgres >= 15)
create or replace view fin_holdings with (security_invoker = true) as
select e.user_id, e.account_id, e.isin,
       sum(e.quantity) as quantity,
       sum(case when e.kind in ('buy') then -e.amount else 0 end) as invested
from fin_depot_events e
group by e.user_id, e.account_id, e.isin
having abs(sum(e.quantity)) > 0.000001;

-- ---------- RLS ----------
do $$
declare t text;
begin
  foreach t in array array['fin_accounts','fin_categories','fin_category_rules','fin_transactions',
    'fin_transaction_splits','fin_receipts','fin_instruments','fin_depot_events','fin_prices']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
  end loop;
end $$;

-- ---------- Rechte ----------
-- RLS filtert nur Zeilen; die Rolle braucht zusätzlich Tabellenrechte (in neueren Supabase-Projekten
-- werden sie für selbst angelegte Tabellen nicht mehr automatisch vergeben -> sonst "permission denied for table ...").
-- Bewusst nur 'authenticated', nicht 'anon'.
grant usage on schema public to authenticated;
grant select, insert, update, delete on
  fin_accounts, fin_categories, fin_category_rules, fin_transactions, fin_transaction_splits,
  fin_receipts, fin_instruments, fin_depot_events, fin_prices
  to authenticated;
grant select on fin_holdings to authenticated;

notify pgrst, 'reload schema';
