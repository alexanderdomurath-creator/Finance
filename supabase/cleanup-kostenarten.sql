-- Bereinigung der ersten Kostenarten-Version (DB-Oberkonten 4010/4020/4030, Konten 4101-4122, Parent an 3000).
-- Im Supabase SQL-Editor ausführen. Bebuchte Konten werden NICHT gelöscht (Ergebnis der Vorabfrage prüfen).

-- 1) Vorabfrage: welche der alten Konten haben Buchungen?
select a.id, a.name, count(i.*) as positionen
from fin_accounts a
left join fin_document_items i on i.account_id = a.id
where a.id in ('4010','4020','4030') or a.id ~ '^41(0[1-9]|1[0-9]|2[0-2])$'
group by a.id, a.name order by a.id;

-- 2) Parent von 3000 (Gehalt) wieder lösen
update fin_accounts set parent_id = null where id = '3000' and parent_id in ('4010','4020','4030');

-- 3) Unbebuchte alte Konten löschen (Kinder zuerst)
delete from fin_accounts a
where (a.id ~ '^41(0[1-9]|1[0-9]|2[0-2])$' or a.id in ('4010','4020','4030'))
  and not exists (select 1 from fin_document_items i where i.account_id = a.id)
  and not exists (select 1 from fin_accounts c where c.parent_id = a.id and c.id <> a.id);
-- Falls Eltern (4010/4020/4030) wegen Kindern stehen blieben: Schritt 3 nach dem ersten Lauf wiederholen.
