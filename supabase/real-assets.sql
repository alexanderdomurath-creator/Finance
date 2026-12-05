-- Real Assets & Inventory (Vermögensgegenstände), Schritt 1: Tabelle fin_assets.
-- Im Supabase SQL-Editor ausführen. Idempotent. Setzt das Hauptbuch-Schema (fin_documents) voraus.

create table if not exists fin_assets (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null default auth.uid() references auth.users on delete cascade,
  name                   text not null,
  category               text not null check (category in (
    'HOME_KITCHEN', 'MUSIC_ART', 'MOBILITY', 'ELECTRONICS', 'JEWELRY_WATCHES', 'OTHER'
  )),
  purchase_date          date not null,
  purchase_price         numeric(14,2) not null check (purchase_price >= 0),
  valuation_model        text not null check (valuation_model in (
    'LINEAR_DEPRECIATION', 'DEGRESSIVE_DEPRECIATION', 'MANUAL_CONSTANT'
  )),
  useful_life_years      numeric(6,2) check (useful_life_years is null or useful_life_years > 0),
  residual_value         numeric(14,2) not null default 0 check (residual_value >= 0),
  manual_current_value   numeric(14,2) check (manual_current_value is null or manual_current_value >= 0),
  linked_transaction_id  uuid references fin_documents(id) on delete set null,
  warranty_end_date      date,
  serial_number          text,
  notes                  text,
  attachments            jsonb not null default '[]'::jsonb,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

create index if not exists fin_assets_user_idx on fin_assets (user_id);
create index if not exists fin_assets_linked_tx_idx on fin_assets (linked_transaction_id) where linked_transaction_id is not null;

create or replace function fin_assets_touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists fin_assets_set_updated_at on fin_assets;
create trigger fin_assets_set_updated_at
  before update on fin_assets
  for each row execute function fin_assets_touch_updated_at();

alter table fin_assets enable row level security;
drop policy if exists own_rows on fin_assets;
create policy own_rows on fin_assets for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on fin_assets to authenticated;

notify pgrst, 'reload schema';
