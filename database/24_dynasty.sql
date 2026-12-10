-- =====================================================================
-- 24: Dynasty mode (optional, off by default). Run AFTER 23. Safe to run more than once.
--   * Every rostered player has a contract: a salary and a last season. Teams have a salary cap.
--   * Startup and offseason drafts price players by round. Pickups cost the winning bid (1 if no bid).
--   * A new signing is 1 year until the GM chooses a length (once).
--   * Dropping a player leaves part of his salary as dead money in each remaining contract season.
--   * Offseason: expiring contracts can be extended with a raise; the rest return to the pool.
-- =====================================================================

alter table leagues add column if not exists dynasty_enabled boolean not null default false;
alter table leagues add column if not exists dynasty_cap int not null default 200 check (dynasty_cap > 0);
alter table leagues add column if not exists dynasty_max_years int not null default 4 check (dynasty_max_years between 1 and 6);
alter table leagues add column if not exists dynasty_dead_pct int not null default 50 check (dynasty_dead_pct between 0 and 100);
alter table leagues add column if not exists dynasty_raise_pct int not null default 20 check (dynasty_raise_pct between 0 and 200);
alter table leagues add column if not exists dynasty_offseason_rounds int not null default 4 check (dynasty_offseason_rounds between 1 and 30);
alter table leagues add column if not exists dynasty_extensions_open boolean not null default false;
alter table leagues add column if not exists dynasty_start_season int;
alter table leagues drop constraint if exists leagues_dynasty_check;
alter table leagues add constraint leagues_dynasty_check check (not (dynasty_enabled and (once_enabled or guillotine_enabled)));

create table if not exists dynasty_contracts (
  league_id    uuid not null references leagues(id) on delete cascade,
  player_id    text not null references players(id),
  salary       int  not null check (salary >= 0),
  end_season   int  not null,
  years_chosen boolean not null default false,
  signed_at    timestamptz not null default now(),
  next_salary  int,          -- set by an extension, applied when the next season starts
  next_end     int,
  primary key (league_id, player_id)
);
create table if not exists dynasty_dead_money (
  id        uuid primary key default gen_random_uuid(),
  league_id uuid not null references leagues(id) on delete cascade,
  team_id   uuid not null references teams(id) on delete cascade,
  season    int  not null,
  player_id text not null references players(id),
  amount    int  not null
);
alter table dynasty_contracts  enable row level security;
alter table dynasty_dead_money enable row level security;
drop policy if exists contracts_read on dynasty_contracts;
create policy contracts_read on dynasty_contracts for select to authenticated using (is_league_member(league_id));
drop policy if exists dead_read on dynasty_dead_money;
create policy dead_read on dynasty_dead_money for select to authenticated using (is_league_member(league_id));
grant select on dynasty_contracts, dynasty_dead_money to authenticated;
grant all on dynasty_contracts, dynasty_dead_money to service_role;

-- ---------- salaries and cap ----------
-- Round scale as a share of the cap. With a 200 cap: 36, 28, 22, 18, 14, 11, 9, 7, 5, 4, 3, 2, then 1.
create or replace function dynasty_slot_salary(p_cap int, p_round int, p_startup boolean) returns int
language sql immutable as $$
  select case when p_round is null then 1 else greatest(1, round(p_cap * coalesce(
    (case when p_startup then array[18,14,11,9,7,5.5,4.5,3.5,2.5,2,1.5,1]::numeric[]
          else array[7,4.5,2.5,1.5]::numeric[] end)[p_round], 0.5) / 100))::int end
$$;

create or replace function dynasty_used(p_team uuid, p_season int) returns int
language sql stable security definer set search_path = public as $$
  select (coalesce((select sum(c.salary) from roster_entries re
                     join dynasty_contracts c on c.league_id = re.league_id and c.player_id = re.player_id
                    where re.team_id = p_team and re.active), 0)
        + coalesce((select sum(amount) from dynasty_dead_money where team_id = p_team and season = p_season), 0))::int
$$;

-- ---------- contracts follow the roster ----------
create or replace function dynasty_on_add() returns trigger
language plpgsql security definer set search_path = public as $$
declare l leagues; v_sal int;
begin
  if not new.active then return new; end if;
  select * into l from leagues where id = new.league_id;
  if not l.dynasty_enabled then return new; end if;
  if new.acquired_via = 'draft' then
    v_sal := dynasty_slot_salary(l.dynasty_cap, new.draft_round, l.current_season <= l.dynasty_start_season);
  elsif new.acquired_via = 'waiver' then
    select greatest(amount, 1) into v_sal from waiver_bids
     where team_id = new.team_id and player_id = new.player_id and status = 'pending' order by created_at desc limit 1;
  end if;
  insert into dynasty_contracts (league_id, player_id, salary, end_season)
  values (new.league_id, new.player_id, coalesce(v_sal, 1), l.current_season)
  on conflict (league_id, player_id) do update
    set salary = excluded.salary, end_season = excluded.end_season, years_chosen = false,
        signed_at = now(), next_salary = null, next_end = null;
  -- pickups must fit under the cap (drafts and commissioner roster fixes are not blocked)
  if (new.acquired_via = 'waiver' or (new.acquired_via = 'free_agent' and (auth.uid() is null or owns_team(new.team_id))))
     and dynasty_used(new.team_id, l.current_season) > l.dynasty_cap then
    raise exception 'Not enough salary cap space (cap %)', l.dynasty_cap;
  end if;
  return new;
end $$;
drop trigger if exists dynasty_on_add on roster_entries;
create trigger dynasty_on_add after insert on roster_entries for each row execute function dynasty_on_add();

create or replace function dynasty_on_release() returns trigger
language plpgsql security definer set search_path = public as $$
declare l leagues; c dynasty_contracts; v_amt int; s int;
begin
  if not (old.active and not new.active) then return new; end if;
  select * into l from leagues where id = old.league_id;
  if not l.dynasty_enabled then return new; end if;
  delete from dynasty_contracts where league_id = old.league_id and player_id = old.player_id returning * into c;
  -- no dead money when a contract simply expires, or when a draft pick is undone
  if c.player_id is null or coalesce(current_setting('app.dyn_rollover', true), '') = '1'
     or (old.acquired_via = 'draft' and coalesce(current_setting('app.dyn_undo', true), '') = '1') then
    return new;
  end if;
  v_amt := ceil(c.salary * l.dynasty_dead_pct / 100.0)::int;
  if v_amt > 0 then
    for s in l.current_season .. c.end_season loop
      insert into dynasty_dead_money (league_id, team_id, season, player_id, amount)
      values (old.league_id, old.team_id, s, old.player_id, v_amt);
    end loop;
  end if;
  return new;
end $$;
drop trigger if exists dynasty_on_release on roster_entries;
create trigger dynasty_on_release after update of active on roster_entries for each row execute function dynasty_on_release();

-- flags a draft pick being changed or cleared, so the player it removes costs nothing
create or replace function dynasty_pick_undo() returns trigger
language plpgsql as $$
begin
  perform set_config('app.dyn_undo', case when tg_when = 'BEFORE' then '1' else '0' end, true);
  return null;
end $$;
drop trigger if exists dynasty_undo_start on draft_picks;
create trigger dynasty_undo_start before update of player_id on draft_picks for each statement execute function dynasty_pick_undo();
drop trigger if exists dynasty_undo_end on draft_picks;
create trigger dynasty_undo_end after update of player_id on draft_picks for each statement execute function dynasty_pick_undo();

-- a trade (checked once every player has moved) can't leave a receiving team over the cap
create or replace function dynasty_trade_cap() returns trigger
language plpgsql security definer set search_path = public as $$
declare l leagues;
begin
  select * into l from leagues where id = new.league_id;
  if l.dynasty_enabled and new.team_id is distinct from old.team_id
     and dynasty_used(new.team_id, l.current_season) > l.dynasty_cap then
    raise exception '% would be over the salary cap', (select name from teams where id = new.team_id);
  end if;
  return null;
end $$;
drop trigger if exists dynasty_trade_cap on roster_entries;
create constraint trigger dynasty_trade_cap after update of team_id on roster_entries
  deferrable initially deferred for each row execute function dynasty_trade_cap();

-- keepers are replaced by contracts
create or replace function dynasty_no_keepers() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.is_keeper and (select dynasty_enabled from leagues where id = new.league_id) then
    raise exception 'Dynasty leagues use contracts instead of keepers. Use Start next season in the Dynasty section.';
  end if;
  return new;
end $$;
drop trigger if exists dynasty_no_keepers on draft_picks;
create trigger dynasty_no_keepers before insert on draft_picks for each row execute function dynasty_no_keepers();

-- ---------- switching it on or off ----------
create or replace function dynasty_mode_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.dynasty_enabled is distinct from old.dynasty_enabled then
    delete from dynasty_contracts where league_id = new.id;
    delete from dynasty_dead_money where league_id = new.id;
    new.dynasty_extensions_open := false;
    if new.dynasty_enabled then
      new.dynasty_start_season := new.current_season;
      insert into dynasty_contracts (league_id, player_id, salary, end_season)
      select new.id, re.player_id, dynasty_slot_salary(new.dynasty_cap, re.draft_round, true), new.current_season
        from roster_entries re where re.league_id = new.id and re.active
      on conflict do nothing;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists dynasty_mode_change on leagues;
create trigger dynasty_mode_change before update on leagues for each row execute function dynasty_mode_change();

-- ---------- blind bids use cap space ----------
create or replace view v_team_budget with (security_invoker = true) as
select t.league_id, s.season, t.id as team_id,
       case when l.dynasty_enabled then l.dynasty_cap else l.waiver_budget end as budget_total,
       case when l.dynasty_enabled then dynasty_used(t.id, s.season)
            else coalesce(sum(b.amount) filter (where b.status = 'won'), 0)::int end as spent,
       case when l.dynasty_enabled then l.dynasty_cap - dynasty_used(t.id, s.season)
            else (l.waiver_budget - coalesce(sum(b.amount) filter (where b.status = 'won'), 0))::int end as remaining
  from teams t
  join leagues l on l.id = t.league_id
  cross join lateral (select l.current_season as season
                      union select season from waiver_bids where league_id = l.id) s
  left join waiver_bids b on b.team_id = t.id and b.season = s.season
 group by t.league_id, s.season, t.id, l.waiver_budget, l.dynasty_enabled, l.dynasty_cap;
revoke all on function dynasty_used(uuid, int) from public, anon;
grant execute on function dynasty_used(uuid, int) to authenticated, service_role;

-- same as before, except in dynasty the cap is checked when the player is actually added (after any drop)
create or replace function place_bid(p_team uuid, p_player text, p_amount int, p_drop text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_league uuid; v_season int; v_rem int; v_id uuid; l leagues;
begin
  v_league := team_league(p_team);
  if not owns_team(p_team) then raise exception 'You can only bid for your own team'; end if;
  select * into l from leagues where id = v_league;
  v_season := l.current_season;
  if not l.waiver_blind_bid then raise exception 'Blind bidding is turned off. Add the player directly.'; end if;
  if p_amount is null or p_amount < 0 then raise exception 'Enter a bid of 0 or more'; end if;
  if l.dynasty_enabled then
    if p_amount > l.dynasty_cap then raise exception 'A bid can''t be more than the salary cap (%)', l.dynasty_cap; end if;
  else
    select remaining into v_rem from v_team_budget where team_id = p_team and season = v_season;
    if p_amount > coalesce(v_rem, 0) then raise exception 'You only have % left to spend', coalesce(v_rem, 0); end if;
  end if;
  if exists (select 1 from roster_entries where league_id = v_league and player_id = p_player and active) then
    raise exception 'That player is on a roster';
  end if;
  if p_drop is not null and not exists (select 1 from roster_entries where team_id = p_team and player_id = p_drop and active) then
    raise exception 'The player you chose to drop is not on your roster';
  end if;
  update waiver_bids set status = 'cancelled', processed_at = now()
   where team_id = p_team and player_id = p_player and status = 'pending';
  insert into waiver_bids (league_id, season, team_id, player_id, drop_player_id, amount)
  values (v_league, v_season, p_team, p_player, p_drop, p_amount) returning id into v_id;
  return v_id;
end $$;

create or replace function process_waivers(p_league uuid) returns int
language plpgsql security definer set search_path = public as $$
declare v_season int; v_dyn boolean; b waiver_bids; v_rem int; v_won int := 0;
begin
  if auth.uid() is not null and not is_commissioner(p_league) then raise exception 'Only the commissioner can process waivers'; end if;
  select current_season, dynasty_enabled into v_season, v_dyn from leagues where id = p_league;
  for b in select * from waiver_bids where league_id = p_league and season = v_season and status = 'pending'
            order by amount desc, created_at asc, id loop
    if exists (select 1 from roster_entries where league_id = p_league and player_id = b.player_id and active) then
      update waiver_bids set status = 'lost', note = 'Another team got this player', processed_at = now() where id = b.id;
      continue;
    end if;
    if player_locked(b.player_id, v_season) then continue; end if;
    if not v_dyn then
      select remaining into v_rem from v_team_budget where team_id = b.team_id and season = v_season;
      if b.amount > coalesce(v_rem, 0) then
        update waiver_bids set status = 'failed', note = 'Not enough budget left', processed_at = now() where id = b.id;
        continue;
      end if;
    end if;
    begin
      perform _execute_add(b.team_id, b.player_id, b.drop_player_id, b.amount);
      update waiver_bids set status = 'won', processed_at = now() where id = b.id;
      v_won := v_won + 1;
    exception when others then
      update waiver_bids set status = 'failed', note = sqlerrm, processed_at = now() where id = b.id;
    end;
  end loop;
  return v_won;
end $$;

-- ---------- what the Contracts tab shows ----------
create or replace function dynasty_roster(p_team uuid)
returns table (player_id text, full_name text, "position" text, nfl_team text, salary int, end_season int,
               years_chosen boolean, can_choose boolean, next_salary int, next_end int, extend_salary int)
language sql stable security definer set search_path = public as $$
  select p.id, p.full_name, p.position, p.nfl_team, c.salary, c.end_season, c.years_chosen,
         not c.years_chosen and c.end_season >= l.current_season and now() <= greatest(c.signed_at + interval '7 days',
             coalesce((select min(kickoff_time) from nfl_games g where g.season = l.current_season and g.season_type = 2), c.signed_at)),
         c.next_salary, c.next_end,
         greatest(c.salary + 1, ceil(c.salary * (100 + l.dynasty_raise_pct) / 100.0)::int)
    from roster_entries re
    join leagues l on l.id = re.league_id
    join players p on p.id = re.player_id
    join dynasty_contracts c on c.league_id = re.league_id and c.player_id = re.player_id
   where re.team_id = p_team and re.active and is_league_member(re.league_id)
   order by c.salary desc, p.full_name
$$;

create or replace function dynasty_set_years(p_team uuid, p_player text, p_years int) returns void
language plpgsql security definer set search_path = public as $$
declare l leagues;
begin
  if not owns_team(p_team) then raise exception 'You can only set contracts for your own team'; end if;
  select * into l from leagues where id = team_league(p_team);
  if p_years is null or p_years < 1 or p_years > l.dynasty_max_years then
    raise exception 'Choose 1 to % years', l.dynasty_max_years;
  end if;
  if not exists (select 1 from dynasty_roster(p_team) r where r.player_id = p_player and r.can_choose) then
    raise exception 'That contract''s length can no longer be changed';
  end if;
  update dynasty_contracts set end_season = l.current_season + p_years - 1, years_chosen = true
   where league_id = l.id and player_id = p_player;
end $$;

-- p_years = 0 cancels an extension while the window is still open
create or replace function dynasty_extend(p_team uuid, p_player text, p_years int) returns void
language plpgsql security definer set search_path = public as $$
declare l leagues; r record; v_next int;
begin
  if not owns_team(p_team) then raise exception 'You can only extend your own players'; end if;
  select * into l from leagues where id = team_league(p_team);
  if not l.dynasty_extensions_open then raise exception 'The extension window is closed'; end if;
  perform pg_advisory_xact_lock(hashtext(p_team::text));
  select * into r from dynasty_roster(p_team) x where x.player_id = p_player;
  if not found or r.end_season > l.current_season then raise exception 'Only expiring contracts can be extended'; end if;
  if p_years = 0 then
    update dynasty_contracts set next_salary = null, next_end = null where league_id = l.id and player_id = p_player;
    return;
  end if;
  if p_years < 1 or p_years > l.dynasty_max_years then raise exception 'Choose 1 to % years', l.dynasty_max_years; end if;
  -- next season's commitments: longer contracts, other extensions, dead money
  select coalesce(sum(case when x.end_season > l.current_season then x.salary else coalesce(x.next_salary, 0) end), 0)
    into v_next from dynasty_roster(p_team) x where x.player_id <> p_player;
  v_next := v_next + coalesce((select sum(amount) from dynasty_dead_money
                                where team_id = p_team and season = l.current_season + 1), 0);
  if v_next + r.extend_salary > l.dynasty_cap then
    raise exception 'That extension would put next season over the cap (% of %)', v_next + r.extend_salary, l.dynasty_cap;
  end if;
  update dynasty_contracts set next_salary = r.extend_salary, next_end = l.current_season + p_years
   where league_id = l.id and player_id = p_player;
end $$;

-- ---------- commissioner ----------
create or replace function dynasty_edit_contract(p_league uuid, p_player text, p_salary int, p_years int) returns void
language plpgsql security definer set search_path = public as $$
declare v_cs int;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can edit contracts'; end if;
  if p_salary is null or p_salary < 0 or p_years is null or p_years < 1 or p_years > 10 then
    raise exception 'Enter a salary of 0 or more and 1 to 10 years';
  end if;
  select current_season into v_cs from leagues where id = p_league;
  update dynasty_contracts set salary = p_salary, end_season = v_cs + p_years - 1, years_chosen = true,
         next_salary = null, next_end = null where league_id = p_league and player_id = p_player;
  if not found then raise exception 'That player has no contract'; end if;
  perform log_commissioner(p_league, 'contract_edited', jsonb_build_object(
    'player', (select full_name from players where id = p_player), 'salary', p_salary, 'years', p_years));
end $$;

create or replace function dynasty_clear_dead(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare d dynasty_dead_money;
begin
  select * into d from dynasty_dead_money where id = p_id;
  if not found or not is_commissioner(d.league_id) then raise exception 'Not allowed'; end if;
  delete from dynasty_dead_money where id = p_id;
  perform log_commissioner(d.league_id, 'dead_money_removed', jsonb_build_object(
    'player', (select full_name from players where id = d.player_id), 'amount', d.amount, 'season', d.season));
end $$;

-- Ends the season: unextended expiring players return to the pool, extensions take effect.
create or replace function dynasty_next_season(p_league uuid, p_force boolean default false) returns int
language plpgsql security definer set search_path = public as $$
declare l leagues; v_n int;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can start the next season'; end if;
  select * into l from leagues where id = p_league for update;
  if not l.dynasty_enabled then raise exception 'This is not a dynasty league'; end if;
  if not p_force and not coalesce((select complete from v_week_complete where season = l.current_season and week = 17), false) then
    raise exception 'Week 17 is not finished yet';
  end if;
  perform set_config('app.dyn_rollover', '1', true);
  perform set_config('app.skip_log', '1', true);
  update roster_entries re set active = false
    from dynasty_contracts c
   where re.league_id = p_league and re.active and c.league_id = p_league and c.player_id = re.player_id
     and c.end_season <= l.current_season and c.next_salary is null;
  get diagnostics v_n = row_count;
  perform set_config('app.dyn_rollover', '0', true);
  update dynasty_contracts set salary = next_salary, end_season = next_end, years_chosen = true,
         next_salary = null, next_end = null where league_id = p_league and next_salary is not null;
  update leagues set current_season = l.current_season + 1, dynasty_extensions_open = false,
         draft_rounds = l.dynasty_offseason_rounds where id = p_league;
  perform set_config('app.skip_log', '0', true);
  perform log_commissioner(p_league, 'dynasty_season_started', jsonb_build_object('season', l.current_season + 1, 'released', v_n));
  return v_n;
end $$;

revoke all on function dynasty_roster(uuid), dynasty_set_years(uuid, text, int), dynasty_extend(uuid, text, int),
  dynasty_edit_contract(uuid, text, int, int), dynasty_clear_dead(uuid), dynasty_next_season(uuid, boolean) from public, anon;
grant execute on function dynasty_roster(uuid), dynasty_set_years(uuid, text, int), dynasty_extend(uuid, text, int),
  dynasty_edit_contract(uuid, text, int, int), dynasty_clear_dead(uuid), dynasty_next_season(uuid, boolean) to authenticated;

notify pgrst, 'reload schema';
