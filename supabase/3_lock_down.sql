-- STEP 3. Run AFTER the new backend and website are live and staff have the new app.
-- Older app versions can no longer apply, decide or delete once this has run.
--
-- From here on only the server can change these tables, whatever the table rules say.
-- That makes it impossible for staff to approve their own leave or give themselves a role.
-- Reading still follows your existing rules.
revoke insert, update, delete, truncate
  on public.users, public.leave_applications, public.leave_approvals
  from anon, authenticated;

-- To undo: grant insert, update, delete on public.users, public.leave_applications,
--          public.leave_approvals to authenticated;
