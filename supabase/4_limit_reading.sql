-- STEP 4. Run in Supabase > SQL Editor any time after step 1. Safe to run twice.
-- Old and new app versions and the website keep working.
--
-- Who can read what:
--   everyone            -> their own profile and requests
--   HOD                 -> plus requests waiting for an HOD in their own department
--   Principal           -> plus requests waiting for the Principal
--   any reviewer        -> plus requests they decided earlier
--   Registrar, admins   -> everything
-- Reviewers can see the staff details of anyone whose request they can see.
begin;

-- These read the tables directly, so the rules below cannot end up checking each other in a circle.
-- They live outside "public" so they cannot be called from the internet.
create schema if not exists private;
grant usage on schema private to authenticated;

create or replace function private.sees_everything() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.users me
    where me.uid = auth.uid() and (me.role = 'admin' or lower(trim(me.title)) = 'registrar')
  )
$$;

create or replace function private.reviews(leave_id bigint, applicant uuid, review_level int) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.users me
    where me.uid = auth.uid() and me.role <> 'faculty' and (
      case lower(trim(me.title))
        when 'hod' then review_level = 2 and me.dept = (select u.dept from public.users u where u.uid = applicant)
        when 'principal' then review_level = 3
        else false
      end
      or exists (
        select 1 from public.leave_approvals a where a.application_id = leave_id and a.decision_by = me.uid
      )
    )
  )
$$;

create or replace function private.reviews_someone(applicant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.leave_applications l
    where l.faculty_id = applicant and private.reviews(l.id, l.faculty_id, l.current_level)
  )
$$;

-- Replaced by the rules below
drop policy if exists "Enable all access for authenticated users" on public.users;
drop policy if exists "Enable all access for authenticated users" on public.leave_applications;
drop policy if exists "Authority can read all leaves" on public.leave_applications;
drop policy if exists "Allow authenticated select" on public.leave_approvals;

drop policy if exists "Read own, assigned or all requests" on public.leave_applications;
create policy "Read own, assigned or all requests" on public.leave_applications
  for select to authenticated using (
    faculty_id = (select auth.uid())
    or (select private.sees_everything())
    or private.reviews(id, faculty_id, current_level)
  );

drop policy if exists "Read own profile and applicants" on public.users;
create policy "Read own profile and applicants" on public.users
  -- No "select" in here: Postgres would refuse "Admin can insert users", which reads this table too
  for select to authenticated using (
    uid = auth.uid() or private.sees_everything() or private.reviews_someone(uid)
  );

drop policy if exists "Read decisions on visible requests" on public.leave_approvals;
create policy "Read decisions on visible requests" on public.leave_approvals
  for select to authenticated using (
    decision_by = (select auth.uid())
    or exists (select 1 from public.leave_applications l where l.id = leave_approvals.application_id)
  );

commit;
