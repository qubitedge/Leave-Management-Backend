-- Tests the Supabase scripts. For an EMPTY practice database only, never the real one:
--   createdb rules_test && psql -v ON_ERROR_STOP=1 -d rules_test -f test/rules.sql
\set QUIET on
\pset tuples_only on
\pset format unaligned
\pset fieldsep '\n'
set client_min_messages = warning;

-- What Supabase provides
do $$ declare r text; begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if not exists (select 1 from pg_roles where rolname = r) then execute format('create role %I', r); end if;
  end loop;
end $$;
alter role service_role bypassrls;
create schema auth;
grant usage on schema auth to public;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;

-- The tables, and the rules that step 4 replaces
create table users (uid uuid primary key, name text, email text, phone text, dept text, title text, role text, level int, created_at timestamptz default now());
create table leave_applications (id bigserial primary key, voice_blob_name text, status text, current_level int, created_at timestamptz default now(), faculty_id uuid references users (uid), leave_type text);
create table leave_approvals (id bigint primary key, decision text, decision_at timestamptz default now(), leave_type text, decision_by uuid references users (uid), role int, application_id bigint references leave_applications (id));
grant all on all tables in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
alter table users enable row level security;
alter table leave_applications enable row level security;
alter table leave_approvals enable row level security;
create policy "Allow deletion of pending applications" on leave_applications for delete using (auth.uid() = faculty_id and status = 'pending');
create policy "Authorities can update leave status" on leave_applications for update to authenticated using (true) with check (true);
create policy "Authority can read all leaves" on leave_applications for select to authenticated using (auth.uid() in (select users.uid from users where users.role = any (array['authority', 'admin'])) or faculty_id = auth.uid());
create policy "Enable all access for authenticated users" on leave_applications for all to authenticated using (true) with check (true);
create policy "Users can insert their own leaves" on leave_applications for insert to authenticated with check (auth.uid() = faculty_id);
create policy "Users can read leaves" on leave_applications for select to authenticated using (faculty_id = auth.uid());
create policy "Allow authenticated insert" on leave_approvals for insert to authenticated with check (true);
create policy "Allow authenticated select" on leave_approvals for select to authenticated using (true);
create policy "Admin can insert users" on users for insert to authenticated with check (exists (select 1 from users admin where admin.uid = auth.uid() and admin.role = 'admin'));
create policy "Enable all access for authenticated users" on users for all to authenticated using (true) with check (true);
create policy "User can read own profile" on users for select using (uid = auth.uid());

create function id(who text) returns uuid language sql immutable as $$ select md5(who)::uuid $$;
insert into users (uid, name, dept, title, role, level)
select id(n), n, d, t, r, case lower(t) when 'hod' then 2 when 'principal' then 3 when 'registrar' then 4 when 'faculty' then 1 else 100 end from (values
  ('admin', 'Administration', 'Admin', 'admin'), ('sysadmin', 'Administration', 'System Admin', 'admin'),
  ('registrar', 'Administration', 'Registrar', 'authority'), ('principal', 'Administration', 'Principal', 'authority'),
  ('hod_cse', 'CSE', 'HOD', 'authority'), ('hod_ece', 'ECE', 'HOD', 'authority'), ('hod_none', null, 'HOD', 'authority'),
  ('fac_cse', 'CSE', 'Faculty', 'faculty'), ('fac_ece', 'ECE', 'faculty', 'faculty'), ('fac_none', null, 'Faculty', 'faculty'),
  ('fake_hod', 'CSE', 'HOD', 'faculty')) v (n, d, t, r);
insert into leave_applications (id, faculty_id, current_level, status) values
  (1, id('fac_cse'), 2, 'pending'), (2, id('fac_ece'), 2, 'pending'), (3, id('hod_cse'), 3, 'pending'),
  (4, id('principal'), 4, 'pending'), (5, id('registrar'), 100, 'pending'), (6, id('fac_ece'), 1, 'approved'),
  (7, id('fac_cse'), 2, 'rejected'), (8, id('fac_none'), 2, 'pending');
insert into leave_approvals (id, decision_by, decision) values (6, id('hod_cse'), 'granted'), (7, id('hod_cse'), 'rejected');
select setval('leave_applications_id_seq', 100);

\i supabase/1_leave_details.sql
\if :{?skip4} \else
\i supabase/4_limit_reading.sql
\i supabase/4_limit_reading.sql
\endif
\i supabase/5_letter.sql
\i supabase/5_letter.sql
update leave_applications set letter = '{"name":"fac_cse"}' where id = 1;

-- Runs one statement as one person and returns its single value, or the error
create function as_user(who text, statement text) returns text language plpgsql as $$
declare result text; begin
  perform set_config('test.uid', id(who)::text, true);
  execute 'set local role authenticated';
  begin execute statement into result;
  exception when insufficient_privilege then result := 'refused'; end;
  execute 'reset role';
  return result;
end $$;
create function check_that(label text, actual text, expected text) returns text language plpgsql as $$ begin
  if actual is distinct from expected then raise exception 'FAILED %: got %, expected %', label, actual, expected; end if;
  return 'ok  ' || label;
end $$;

-- Who reads what
select check_that(who || ' reads requests', as_user(who, 'select string_agg(id::text, '','' order by id) from leave_applications'), leaves),
       check_that(who || ' reads staff', as_user(who, 'select string_agg(name, '','' order by name) from users'), staff),
       check_that(who || ' reads decisions', as_user(who, 'select string_agg(id::text, '','' order by id) from leave_approvals'), decisions)
from (values
  ('admin', '1,2,3,4,5,6,7,8', (select string_agg(name, ',' order by name) from users), '6,7'),
  ('sysadmin', '1,2,3,4,5,6,7,8', (select string_agg(name, ',' order by name) from users), '6,7'),
  ('registrar', '1,2,3,4,5,6,7,8', (select string_agg(name, ',' order by name) from users), '6,7'),
  ('principal', '3,4', 'hod_cse,principal', null),
  ('hod_cse', '1,3,6,7', 'fac_cse,fac_ece,hod_cse', '6,7'), -- 6 is another department, but they decided it
  ('hod_ece', '2', 'fac_ece,hod_ece', null),
  ('hod_none', null, 'hod_none', null), -- no department must not match another missing department
  ('fac_cse', '1,7', 'fac_cse', '7'),
  ('fac_ece', '2,6', 'fac_ece', '6'),
  ('fake_hod', null, 'fake_hod', null),
  ('login_without_profile', null, null, null)) t (who, leaves, staff, decisions);

-- The queries the website and apps run
select check_that('HOD review list', as_user('hod_cse', $q$ select string_agg(l.id::text || u.name, ',') from leave_applications l join users u on u.uid = l.faculty_id where l.current_level = 2 and l.status = 'pending' and u.dept = 'CSE' $q$), '1fac_cse'),
       check_that('Principal review list', as_user('principal', $q$ select string_agg(l.id::text || u.name, ',') from leave_applications l join users u on u.uid = l.faculty_id where l.current_level = 3 and l.status = 'pending' $q$), '3hod_cse'),
       check_that('HOD decision history', as_user('hod_cse', $q$ select string_agg(l.id::text || u.name, ',' order by l.id) from leave_approvals a join leave_applications l on l.id = a.application_id join users u on u.uid = l.faculty_id where a.decision_by = auth.uid() $q$), '6fac_ece,7fac_cse'),
       check_that('Registrar overview', as_user('registrar', $q$ select (select count(*) from users) || '/' || (select count(*) from leave_applications l join users u on u.uid = l.faculty_id) $q$), '11/8');

-- A letter can be read by whoever can see its request
select check_that(who || ' reads the letter', as_user(who, $q$ select letter ->> 'name' from leave_applications where id = 1 $q$), expected)
from (values ('fac_cse', 'fac_cse'), ('hod_cse', 'fac_cse'), ('hod_ece', null), ('fac_ece', null)) t (who, expected);

-- Nobody can give themselves a role
select check_that('faculty cannot become admin', coalesce(as_user('fac_cse', $q$ update users set role = 'admin' where uid = auth.uid() returning role $q$), 'nothing changed'), 'nothing changed');

select check_that('admin rule still works', as_user('admin', $q$ insert into users (uid, name, role) values (md5('new')::uuid, 'new', 'faculty') returning name $q$), 'new'),
       check_that('faculty cannot add staff', as_user('fac_cse', $q$ insert into users (uid, role) values (gen_random_uuid(), 'admin') returning role $q$), 'refused');

-- Adding a decision must not open the request to the person who added it
select check_that('fake decision', as_user('fac_cse', $q$ insert into leave_approvals (id, decision_by, application_id) values (99, auth.uid(), 4) returning id $q$), '99');
select check_that('fake decision opens nothing', as_user('fac_cse', 'select string_agg(id::text, '','' order by id) from leave_applications'), '1,7');

-- The old app writes directly and must keep working until step 3
select check_that('old app: apply', as_user('fac_cse', $q$ insert into leave_applications (faculty_id, current_level, status) values (auth.uid(), 2, 'pending') returning status $q$), 'pending');
select check_that('old app: HOD approves', as_user('hod_cse', $q$ update leave_applications set status = 'approved' where id = 1 returning status $q$), 'approved');
select check_that('old app: HOD records it', as_user('hod_cse', $q$ insert into leave_approvals (id, decision_by, decision) values (1, auth.uid(), 'granted') returning decision $q$), 'granted');
select check_that('old app: delete own request', as_user('fac_ece', $q$ delete from leave_applications where id = 2 returning id $q$), '2');

-- After step 3 only the server writes, and reading still works
\i supabase/3_lock_down.sql
select check_that('locked: approve own leave', as_user('fac_cse', $q$ update leave_applications set status = 'approved' where faculty_id = auth.uid() returning id $q$), 'refused'),
       check_that('locked: apply directly', as_user('fac_cse', $q$ insert into leave_applications (faculty_id) values (auth.uid()) returning id $q$), 'refused'),
       check_that('locked: edit own role', as_user('fac_cse', $q$ update users set role = 'admin' where uid = auth.uid() returning role $q$), 'refused'),
       check_that('locked: admin adds staff directly', as_user('admin', $q$ insert into users (uid) values (gen_random_uuid()) returning role $q$), 'refused'),
       check_that('locked: HOD still reads', as_user('hod_cse', 'select string_agg(id::text, '','' order by id) from leave_applications'), '1,3,6,7,101');

-- The server, and people who are not signed in
begin;
set local role service_role;
update leave_applications set status = 'approved' where id = 3;
select check_that('server reads and writes', (select count(*)::text from leave_applications) || (select status from leave_applications where id = 3), '8approved');
commit;
begin;
set local role anon;
select check_that('signed out: nothing', (select count(*)::text from leave_applications) || (select count(*) from users) || (select count(*) from leave_approvals), '000');
commit;
\echo ALL RULES OK
