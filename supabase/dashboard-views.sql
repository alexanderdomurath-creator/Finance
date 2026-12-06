-- Serverseitige Monats-Aggregation für Dashboard-KPIs & -Charts.
-- Im Supabase SQL-Editor ausführen. Idempotent.
-- security_invoker = true stellt sicher, dass RLS (user_id = auth.uid()) der Basistabellen greift.

CREATE OR REPLACE VIEW public.fin_dashboard_monthly_totals
WITH (security_invoker = true)
AS
SELECT
  to_char(d.posting_date, 'YYYY-MM') AS month,
  i.account_id,
  a.name AS account_name,
  a.account_class,
  d.status,
  COUNT(*)::int AS item_count,
  ROUND(SUM(i.amount), 2) AS total_amount
FROM public.fin_document_items i
JOIN public.fin_documents d ON d.id = i.document_id
LEFT JOIN public.fin_accounts a ON a.id = i.account_id
WHERE d.status <> 'reversed'
GROUP BY
  to_char(d.posting_date, 'YYYY-MM'),
  i.account_id,
  a.name,
  a.account_class,
  d.status;

GRANT SELECT ON public.fin_dashboard_monthly_totals TO authenticated;

NOTIFY pgrst, 'reload schema';
