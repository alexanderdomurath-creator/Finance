-- Belegnotiz (Freitext pro Beleg) auf fin_documents.
-- Im Supabase SQL-Editor ausführen. Idempotent. Setzt das Hauptbuch-Schema (fin_documents) voraus.
-- Die RPC fin_post_document bleibt unverändert: die App setzt notes per UPDATE auf fin_documents.

alter table fin_documents
  add column if not exists notes text;
