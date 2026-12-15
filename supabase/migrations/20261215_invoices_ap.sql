-- Eingangsrechnungen (Kreditoren / Offene Posten) & Ausgleichshistorie für Stash
-- Idempotent im Supabase SQL-Editor ausführen. Setzt fin_accounts, fin_documents, fin_cost_objects voraus.

-- 1. Bebuchbares Verbindlichkeitskonto 2120 unter Sammelkonto 2100 anlegen (falls 2100 existiert)
-- Im SQL-Editor ist auth.uid() null -> user_id wird aus bestehenden fin_accounts (bzw. auth.users) übernommen.
INSERT INTO public.fin_accounts (id, user_id, name, account_class, parent_id, is_active)
SELECT '2120',
       u.user_id,
       'Sonstige Verbindlichkeiten',
       'liability',
       CASE WHEN EXISTS (SELECT 1 FROM public.fin_accounts WHERE id = '2100') THEN '2100' ELSE NULL END,
       true
FROM (
  SELECT COALESCE(
    auth.uid(),
    (SELECT DISTINCT user_id FROM public.fin_accounts LIMIT 1),
    (SELECT id FROM auth.users WHERE (SELECT count(*) FROM auth.users) = 1 LIMIT 1)
  ) AS user_id
) u
WHERE u.user_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.fin_accounts WHERE id = '2120');

-- 2. Eingangsrechnungen (fin_invoices)
CREATE TABLE IF NOT EXISTS public.fin_invoices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users ON DELETE CASCADE,
  document_id        uuid REFERENCES public.fin_documents(id) ON DELETE SET NULL,
  vendor_name        text NOT NULL DEFAULT '',
  vendor_iban        text,
  payment_reference  text,
  invoice_number     text,
  invoice_date       date NOT NULL,
  due_date           date,
  total_amount       numeric(14,2) NOT NULL CHECK (total_amount > 0),
  open_amount        numeric(14,2) NOT NULL CHECK (open_amount >= 0),
  currency           text NOT NULL DEFAULT 'EUR',
  tax_amount         numeric(14,2),
  clearing_status    text NOT NULL DEFAULT 'open' CHECK (clearing_status IN ('open', 'partially_cleared', 'cleared', 'reversed')),
  payable_account_id text NOT NULL DEFAULT '2120' REFERENCES public.fin_accounts(id),
  gl_account_id      text NOT NULL REFERENCES public.fin_accounts(id),
  cost_object_id     uuid REFERENCES public.fin_cost_objects(id) ON DELETE SET NULL,
  line_items         jsonb NOT NULL DEFAULT '[]'::jsonb,
  confidence         numeric(4,3),
  notes              text,
  dms_ref            jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS fin_invoices_user_status_idx
  ON public.fin_invoices (user_id, clearing_status, due_date);
CREATE INDEX IF NOT EXISTS fin_invoices_doc_idx
  ON public.fin_invoices (document_id) WHERE document_id IS NOT NULL;

ALTER TABLE public.fin_invoices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON public.fin_invoices;
CREATE POLICY own_rows ON public.fin_invoices FOR ALL TO authenticated
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fin_invoices TO authenticated;

-- 3. Ausgleichszuordnungen (fin_invoice_clearings) für Voll- & Teilzahlungen sowie Storno-Nachvollziehbarkeit
CREATE TABLE IF NOT EXISTS public.fin_invoice_clearings (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users ON DELETE CASCADE,
  invoice_id           uuid NOT NULL REFERENCES public.fin_invoices(id) ON DELETE CASCADE,
  clearing_document_id uuid REFERENCES public.fin_documents(id) ON DELETE SET NULL,
  bank_document_id     uuid REFERENCES public.fin_documents(id) ON DELETE SET NULL,
  amount               numeric(14,2) NOT NULL CHECK (amount > 0),
  clearing_date        date NOT NULL,
  match_score          int,
  match_details        jsonb,
  is_reversed          boolean NOT NULL DEFAULT false,
  reversed_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS fin_invoice_clearings_inv_idx
  ON public.fin_invoice_clearings (invoice_id, is_reversed);

ALTER TABLE public.fin_invoice_clearings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON public.fin_invoice_clearings;
CREATE POLICY own_rows ON public.fin_invoice_clearings FOR ALL TO authenticated
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fin_invoice_clearings TO authenticated;

NOTIFY pgrst, 'reload schema';
