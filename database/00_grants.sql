-- =====================================================================
-- 00: Let the website (signed-in users) and the server functions reach the tables.
-- Run FIRST on a new Supabase project, or any time you see "permission denied for table ...".
-- Row Level Security (set up in the other files) still decides who can see or change what.
-- Safe to run more than once. Re-run after adding new tables if needed.
-- =====================================================================
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;

alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant all on tables to service_role;

-- Safety check: this should return NO rows (every table must have Row Level Security on)
select tablename from pg_tables where schemaname = 'public' and not rowsecurity;
