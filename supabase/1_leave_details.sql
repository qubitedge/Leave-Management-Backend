-- STEP 1. Run in Supabase > SQL Editor BEFORE deploying the new backend, website or app.
-- Safe to run twice. Nothing is deleted, and older app versions keep working.
begin;

alter table public.leave_applications
  add column if not exists from_date date,
  add column if not exists to_date date,
  add column if not exists rejection_reason text;

alter table public.leave_applications drop constraint if exists leave_dates_in_order;
alter table public.leave_applications add constraint leave_dates_in_order check (to_date >= from_date);

-- Phones that receive notifications. No policies on purpose: only the server may read this.
create table if not exists public.device_tokens (
  token text primary key,
  uid uuid not null references public.users (uid) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.device_tokens enable row level security;
revoke all on public.device_tokens from anon, authenticated;
grant all on public.device_tokens to service_role;

-- Old decisions stored the request's id in "id" but never filled in application_id,
-- so Decision History could not find the request they belong to.
update public.leave_approvals p
set application_id = p.id
where p.application_id is null
  and exists (select 1 from public.leave_applications a where a.id = p.id);

-- Live updates on the website and app need Supabase to broadcast changes to this table.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime' and not puballtables)
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'leave_applications') then
    alter publication supabase_realtime add table public.leave_applications;
  end if;
end $$;

commit;

notify pgrst, 'reload schema';
