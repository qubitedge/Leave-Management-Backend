-- STEP 2. Read-only. Shows every table rule.
--   warning = 'RLS IS OFF'            -> anyone signed in can read the whole table
--   warning = 'TRUSTS user_metadata'  -> users can edit user_metadata, so they can fool this rule
select
  c.relname as table_name,
  p.policyname,
  p.cmd,
  p.roles,
  p.qual as can_see_or_change,
  p.with_check as can_write,
  case
    when not c.relrowsecurity then 'RLS IS OFF'
    when concat(p.qual, p.with_check) ilike '%user_metadata%' then 'TRUSTS user_metadata'
  end as warning
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
left join pg_policies p on p.schemaname = n.nspname and p.tablename = c.relname
where (n.nspname = 'public' and c.relkind = 'r') or (n.nspname = 'storage' and c.relname = 'objects')
order by warning nulls last, table_name, p.policyname;
