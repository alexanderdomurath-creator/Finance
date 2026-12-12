-- Gehaltsabrechnungen (SAP PDF-Import & Brutto-Netto-Abgleich)
-- Im Supabase SQL-Editor ausführen. Idempotent.

create table if not exists fin_payslips (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null default auth.uid() references auth.users on delete cascade,
  period              text not null check (period ~ '^\d{4}-\d{2}$'),
  pay_date            date,
  employer            text not null default '',
  tax_class           text not null default '',
  gross_base          numeric(12,2) not null default 0,
  gross_bonus         numeric(12,2) not null default 0,
  gross_benefit       numeric(12,2) not null default 0,
  gross_total         numeric(12,2) not null default 0,
  tax_income          numeric(12,2) not null default 0,
  tax_soli            numeric(12,2) not null default 0,
  tax_church          numeric(12,2) not null default 0,
  sv_kv               numeric(12,2) not null default 0,
  sv_rv               numeric(12,2) not null default 0,
  sv_av               numeric(12,2) not null default 0,
  sv_pv               numeric(12,2) not null default 0,
  other_deductions    numeric(12,2) not null default 0,
  other_additions     numeric(12,2) not null default 0,
  net_statutory       numeric(12,2) not null default 0,
  net_payout          numeric(12,2) not null default 0,
  matched_document_id uuid references fin_documents(id) on delete set null,
  line_items          jsonb not null default '[]'::jsonb,
  notes               text not null default '',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (user_id, period, employer)
);

create index if not exists idx_fin_payslips_user_period on fin_payslips (user_id, period desc);

alter table fin_payslips enable row level security;
drop policy if exists own_rows on fin_payslips;
create policy own_rows on fin_payslips for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on fin_payslips to authenticated;

notify pgrst, 'reload schema';
