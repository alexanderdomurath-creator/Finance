-- Bereinigung doppelter Umbuchungen ("Split-Buchung Bankseite")
-- Schritt 1: Zuerst nur die Vorschau (SELECT) im Supabase SQL-Editor ausführen und prüfen.
-- Schritt 2: Erst nach Prüfung den UPDATE-Block unten einkommentieren und ausführen.

with split_docs as (
  select
    d.id,
    d.user_id,
    d.posting_date,
    d.merchant_id,
    d.total_amount,
    d.created_at,
    bank.account_id as bank_account_id,
    bool_or(counter.cost_object_id is not null) as has_cost_object,
    string_agg(distinct counter.account_id, ',' order by counter.account_id) as counter_accounts
  from fin_documents d
  join fin_document_items bank
    on bank.document_id = d.id
   and bank.description = 'Split-Buchung Bankseite'
  left join fin_document_items counter
    on counter.document_id = d.id
   and counter.id <> bank.id
  where d.status <> 'reversed'
  group by d.id, d.user_id, d.posting_date, d.merchant_id, d.total_amount, d.created_at, bank.account_id
),
ranked as (
  select
    s.*,
    count(*) over (
      partition by s.user_id, s.posting_date, s.merchant_id, s.total_amount, s.bank_account_id
    ) as dup_count,
    row_number() over (
      partition by s.user_id, s.posting_date, s.merchant_id, s.total_amount, s.bank_account_id
      order by s.has_cost_object desc, s.created_at desc, s.id desc
    ) as rn
  from split_docs s
)
select
  r.id,
  r.posting_date,
  r.total_amount,
  r.bank_account_id,
  r.counter_accounts,
  r.has_cost_object,
  r.created_at,
  case when r.rn = 1 then 'BEHALTEN' else 'STORNIEREN' end as aktion
from ranked r
where r.dup_count > 1
order by r.posting_date desc, r.total_amount desc, r.rn asc;

-- Schritt 2 (nach Prüfung der Vorschau einkommentieren und ausführen):
/*
begin;

with split_docs as (
  select
    d.id,
    d.user_id,
    d.posting_date,
    d.merchant_id,
    d.total_amount,
    d.created_at,
    bank.account_id as bank_account_id,
    bool_or(counter.cost_object_id is not null) as has_cost_object
  from fin_documents d
  join fin_document_items bank
    on bank.document_id = d.id
   and bank.description = 'Split-Buchung Bankseite'
  left join fin_document_items counter
    on counter.document_id = d.id
   and counter.id <> bank.id
  where d.status <> 'reversed'
  group by d.id, d.user_id, d.posting_date, d.merchant_id, d.total_amount, d.created_at, bank.account_id
),
ranked as (
  select
    s.id,
    row_number() over (
      partition by s.user_id, s.posting_date, s.merchant_id, s.total_amount, s.bank_account_id
      order by s.has_cost_object desc, s.created_at desc, s.id desc
    ) as rn
  from split_docs s
)
update fin_documents
set status = 'reversed'
where id in (select id from ranked where rn > 1);

commit;
*/
