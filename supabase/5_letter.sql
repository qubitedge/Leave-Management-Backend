-- STEP 5. Run in Supabase > SQL Editor BEFORE deploying the backend that writes letters.
-- Safe to run twice. Nothing is deleted, and older app versions keep working.
--
-- The letter as it was sent. Who can read it follows the rules of the request it belongs to.
alter table public.leave_applications add column if not exists letter jsonb;

notify pgrst, 'reload schema';
