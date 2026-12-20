-- =====================================================================
-- 29: A real trade deadline. Run AFTER 28. Safe to run more than once.
--   leagues.trade_deadline: after this date and time nobody can propose a trade or send a counter-offer. Empty means no deadline.
--   Trades that were already proposed can still be answered and approved, and the approval duration (database file 25) still applies.
--   The commissioner sets it in Commissioner tools > Playoffs & trades > Trade deadline.
-- =====================================================================
alter table leagues add column if not exists trade_deadline timestamptz;

create or replace function trade_deadline_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare v timestamptz;
begin
  select trade_deadline into v from leagues where id = new.league_id;
  if v is not null and now() > v then
    raise exception 'The trade deadline has passed. New trades can''t be proposed.';
  end if;
  return new;
end $$;
drop trigger if exists trade_deadline_guard on trades;
create trigger trade_deadline_guard before insert on trades for each row execute function trade_deadline_guard();

notify pgrst, 'reload schema';
