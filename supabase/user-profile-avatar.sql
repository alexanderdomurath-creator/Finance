-- Erweitert user_profiles um ein Profilfoto (gekoppelt an timeline_sync_key / user_id).
-- Im Supabase SQL-Editor ausführen. Idempotent. Ohne diese Spalte nutzt Stash weiterhin localStorage.

alter table if exists user_profiles add column if not exists avatar_url text;

notify pgrst, 'reload schema';
