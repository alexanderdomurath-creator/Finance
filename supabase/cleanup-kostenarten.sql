-- Bereinigung der ersten Kostenarten-Version (DB-Oberkonten 4010/4020/4030, Konten 4101-4122, Parent an 3000).
-- Im Supabase SQL-Editor in einem Rutsch ausführen. Bebuchte Konten werden NICHT gelöscht, sondern
-- inaktiv gesetzt und aus der Hierarchie gelöst (Buchungen bleiben unverändert; Belege sind unveränderbar).

begin;

-- 1) Parent von 3000 (Gehalt) wieder lösen
update fin_accounts set parent_id = null
where id = '3000' and parent_id in ('4010','4020','4030');

-- 2) Unbebuchte Kostenarten 4101-4122 löschen
delete from fin_accounts a
where a.id ~ '^41(0[1-9]|1[0-9]|2[0-2])$'
  and not exists (select 1 from fin_document_items i where i.account_id = a.id);

-- 3) Bebuchte Reste: aus der Hierarchie lösen und inaktiv setzen
update fin_accounts set parent_id = null, is_active = false
where id ~ '^41(0[1-9]|1[0-9]|2[0-2])$';

-- 4) DB-Oberkonten löschen, sobald nichts mehr daran hängt und nicht bebucht
delete from fin_accounts a
where a.id in ('4010','4020','4030')
  and not exists (select 1 from fin_accounts c where c.parent_id = a.id)
  and not exists (select 1 from fin_document_items i where i.account_id = a.id);

-- Kontrolle: übrig gebliebene alte Konten (sollte leer sein, sonst waren sie bebucht)
select a.id, a.name, a.is_active, (select count(*) from fin_document_items i where i.account_id = a.id) as positionen
from fin_accounts a
where a.id in ('4010','4020','4030') or a.id ~ '^41(0[1-9]|1[0-9]|2[0-2])$'
order by a.id;

commit;
