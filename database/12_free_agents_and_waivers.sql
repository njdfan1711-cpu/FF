-- =====================================================================
-- 12: Free agency, blind-bid waivers (optional), moves, budget
-- Run AFTER 11. Safe to run more than once.
--
-- Two modes, chosen by the commissioner (Commissioner tools -> Waivers):
--   OFF (default): first come, first served. A GM adds a free agent right away (and drops someone if full).
--   ON  (blind bid): each GM starts every season with a budget (default 100). GMs place secret bids on free
--       agents. Bids are processed when the week turns over, Tuesday 12:00 AM Eastern: highest bid wins,
--       a tie goes to the bid placed first. A winning bid spends that money.
-- In both modes a player is LOCKED (can't be added, dropped, bid on or traded) from kickoff of his
-- game until Tuesday 12:00 AM Eastern.
-- Every add/drop and every trade counts as one "move" for the team.
-- =====================================================================
alter table leagues add column if not exists waiver_blind_bid boolean not null default false;
alter table leagues add column if not exists waiver_budget int not null default 100 check (waiver_budget >= 0);
alter table leagues add column if not exists last_rolled_season int;
alter table leagues add column if not exists last_rolled_week int;

create table if not exists transactions (
  id         uuid primary key default gen_random_uuid(),
  league_id  uuid not null references leagues(id) on delete cascade,
  season     int  not null,
  team_id    uuid not null references teams(id) on delete cascade,
  kind       text not null check (kind in ('add', 'drop', 'add_drop', 'trade')),
  player_in  text references players(id),
  player_out text references players(id),
  amount     int,                      -- winning bid, when it was a blind-bid add
  trade_id   uuid,
  created_at timestamptz not null default now()
);
create index if not exists transactions_league_idx on transactions (league_id, season, created_at desc);

create table if not exists waiver_bids (
  id             uuid primary key default gen_random_uuid(),
  league_id      uuid not null references leagues(id) on delete cascade,
  season         int  not null,
  team_id        uuid not null references teams(id) on delete cascade,
  player_id      text not null references players(id),
  drop_player_id text references players(id),
  amount         int  not null check (amount >= 0),
  status         text not null default 'pending' check (status in ('pending', 'won', 'lost', 'failed', 'cancelled')),
  note           text,
  created_at     timestamptz not null default now(),
  processed_at   timestamptz
);
create unique index if not exists waiver_bids_one_pending on waiver_bids (team_id, player_id) where status = 'pending';

alter table transactions enable row level security;
alter table waiver_bids  enable row level security;
drop policy if exists transactions_read on transactions;
create policy transactions_read on transactions for select to authenticated using (is_league_member(league_id));
-- bids are secret until they have been processed; you always see your own
drop policy if exists waiver_bids_read on waiver_bids;
create policy waiver_bids_read on waiver_bids for select to authenticated
  using (owns_team(team_id) or (status <> 'pending' and is_league_member(league_id)));
grant select on transactions, waiver_bids to authenticated;
grant all on transactions, waiver_bids to service_role;

-- ---------- budget + moves (shown on Standings) ----------
create or replace view v_team_budget with (security_invoker = true) as
select t.league_id, s.season, t.id as team_id, l.waiver_budget as budget_total,
       coalesce(sum(b.amount) filter (where b.status = 'won'), 0)::int as spent,
       (l.waiver_budget - coalesce(sum(b.amount) filter (where b.status = 'won'), 0))::int as remaining
  from teams t
  join leagues l on l.id = t.league_id
  cross join lateral (select l.current_season as season
                      union select season from waiver_bids where league_id = l.id) s
  left join waiver_bids b on b.team_id = t.id and b.season = s.season
 group by t.league_id, s.season, t.id, l.waiver_budget;

create or replace view v_team_moves with (security_invoker = true) as
select league_id, season, team_id, count(*)::int as moves
  from transactions group by league_id, season, team_id;
grant select on v_team_budget, v_team_moves to authenticated;

-- ---------- helpers ----------
create or replace function roster_limit(p_league uuid) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(value::int), 0)::int from leagues l, jsonb_each_text(l.roster_slots) where l.id = p_league
$$;
create or replace function roster_count(p_team uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from roster_entries where team_id = p_team and active
$$;
grant execute on function roster_limit(uuid), roster_count(uuid) to authenticated;

-- Players nobody has on a roster, best season scorers first
create or replace function free_agent_list(p_league uuid, p_q text default null, p_pos text default null, p_limit int default 50)
returns table (id text, full_name text, "position" text, nfl_team text, locked boolean, season_points numeric)
language sql stable security definer set search_path = public as $$
  select p.id, p.full_name, p.position, p.nfl_team, player_locked(p.id, l.current_season),
         coalesce((select sum(pts.points) from v_player_week_points pts
                    where pts.league_id = p_league and pts.player_id = p.id and pts.season = l.current_season), 0)
    from players p
    join leagues l on l.id = p_league
   where is_league_member(p_league)
     and p.position in ('QB', 'RB', 'WR', 'TE', 'K', 'DEF')
     and not exists (select 1 from roster_entries re where re.league_id = p_league and re.player_id = p.id and re.active)
     and (p_q is null or p.full_name ilike '%' || p_q || '%')
     and (p_pos is null or p.position = p_pos)
   order by 6 desc, p.full_name
   limit least(coalesce(p_limit, 50), 200)
$$;
grant execute on function free_agent_list(uuid, text, text, int) to authenticated;

-- Adds a player (and optionally drops one) for a team. Used by claims and by bid processing.
create or replace function _execute_add(p_team uuid, p_player text, p_drop text, p_amount int) returns void
language plpgsql security definer set search_path = public as $$
declare v_league uuid; v_season int; v_cnt int; v_limit int; v_drop_entry uuid; v_blind boolean;
begin
  select t.league_id, l.current_season, l.waiver_blind_bid into v_league, v_season, v_blind
    from teams t join leagues l on l.id = t.league_id where t.id = p_team;

  if exists (select 1 from roster_entries where league_id = v_league and player_id = p_player and active) then
    raise exception 'That player was already taken';
  end if;
  if player_locked(p_player, v_season) then raise exception 'That player is locked until Tuesday at midnight'; end if;

  if p_drop is not null then
    select id into v_drop_entry from roster_entries where team_id = p_team and player_id = p_drop and active;
    if v_drop_entry is null then raise exception 'The player you chose to drop is not on your roster'; end if;
    if player_locked(p_drop, v_season) then raise exception 'The player you chose to drop is locked until Tuesday at midnight'; end if;
  end if;

  v_cnt := roster_count(p_team);
  v_limit := roster_limit(v_league);
  if v_cnt - (case when v_drop_entry is null then 0 else 1 end) + 1 > v_limit then
    raise exception 'Your roster is full (% players). Choose a player to drop.', v_limit;
  end if;

  if v_drop_entry is not null then
    update roster_entries set active = false where id = v_drop_entry;
    delete from lineups lu
     where lu.team_id = p_team and lu.player_id = p_drop
       and coalesce(player_game_kickoff(lu.player_id, lu.season, lu.week), 'infinity') > now();
  end if;

  insert into roster_entries (league_id, team_id, player_id, acquired_via)
  values (v_league, p_team, p_player, case when v_blind then 'waiver' else 'free_agent' end);

  insert into transactions (league_id, season, team_id, kind, player_in, player_out, amount)
  values (v_league, v_season, p_team, case when p_drop is null then 'add' else 'add_drop' end, p_player, p_drop, p_amount);
end $$;
revoke all on function _execute_add(uuid, text, text, int) from public, anon, authenticated;

-- Immediate claim (only when blind bidding is OFF)
create or replace function claim_free_agent(p_team uuid, p_player text, p_drop text default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_league uuid;
begin
  v_league := team_league(p_team);
  if not owns_team(p_team) then raise exception 'You can only add players to your own team'; end if;
  if (select waiver_blind_bid from leagues where id = v_league) then
    raise exception 'This league uses blind bids. Place a bid instead.';
  end if;
  perform _execute_add(p_team, p_player, p_drop, null);
end $$;

-- Secret bid (only when blind bidding is ON). Placing a bid again for the same player replaces it.
create or replace function place_bid(p_team uuid, p_player text, p_amount int, p_drop text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_league uuid; v_season int; v_rem int; v_id uuid;
begin
  v_league := team_league(p_team);
  if not owns_team(p_team) then raise exception 'You can only bid for your own team'; end if;
  select current_season into v_season from leagues where id = v_league;
  if not (select waiver_blind_bid from leagues where id = v_league) then
    raise exception 'Blind bidding is turned off. Add the player directly.';
  end if;
  if p_amount is null or p_amount < 0 then raise exception 'Enter a bid of 0 or more'; end if;
  select remaining into v_rem from v_team_budget where team_id = p_team and season = v_season;
  if p_amount > coalesce(v_rem, 0) then raise exception 'You only have % left to spend', coalesce(v_rem, 0); end if;
  if exists (select 1 from roster_entries where league_id = v_league and player_id = p_player and active) then
    raise exception 'That player is on a roster';
  end if;
  if player_locked(p_player, v_season) then raise exception 'That player is locked until Tuesday at midnight'; end if;
  if p_drop is not null and not exists (select 1 from roster_entries where team_id = p_team and player_id = p_drop and active) then
    raise exception 'The player you chose to drop is not on your roster';
  end if;

  update waiver_bids set status = 'cancelled', processed_at = now()
   where team_id = p_team and player_id = p_player and status = 'pending';
  insert into waiver_bids (league_id, season, team_id, player_id, drop_player_id, amount)
  values (v_league, v_season, p_team, p_player, p_drop, p_amount) returning id into v_id;
  return v_id;
end $$;

create or replace function cancel_bid(p_bid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v waiver_bids;
begin
  select * into v from waiver_bids where id = p_bid and status = 'pending';
  if not found then raise exception 'That bid is not pending'; end if;
  if not owns_team(v.team_id) then raise exception 'Not allowed'; end if;
  update waiver_bids set status = 'cancelled', processed_at = now() where id = p_bid;
end $$;

-- A plain drop from the roster screen (counts as a move)
create or replace function drop_my_player(p_entry uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_re roster_entries; v_season int;
begin
  select * into v_re from roster_entries where id = p_entry and active;
  if not found then raise exception 'Roster entry not found'; end if;
  if not owns_team(v_re.team_id) then raise exception 'You can only drop players from your own team'; end if;
  select current_season into v_season from leagues where id = v_re.league_id;
  if player_locked(v_re.player_id, v_season) then raise exception 'That player is locked until Tuesday at midnight'; end if;
  update roster_entries set active = false where id = p_entry;
  delete from lineups lu
   where lu.team_id = v_re.team_id and lu.player_id = v_re.player_id
     and coalesce(player_game_kickoff(lu.player_id, lu.season, lu.week), 'infinity') > now();
  insert into transactions (league_id, season, team_id, kind, player_out)
  values (v_re.league_id, v_season, v_re.team_id, 'drop', v_re.player_id);
end $$;

-- Runs the blind bids. Highest bid first; a tie goes to the earlier bid.
-- A bid on a locked player is left pending for the next run.
create or replace function process_waivers(p_league uuid) returns int
language plpgsql security definer set search_path = public as $$
declare v_season int; b waiver_bids; v_rem int; v_won int := 0;
begin
  if auth.uid() is not null and not is_commissioner(p_league) then raise exception 'Only the commissioner can process waivers'; end if;
  select current_season into v_season from leagues where id = p_league;

  for b in select * from waiver_bids where league_id = p_league and season = v_season and status = 'pending'
            order by amount desc, created_at asc, id loop
    if exists (select 1 from roster_entries where league_id = p_league and player_id = b.player_id and active) then
      update waiver_bids set status = 'lost', note = 'Another team got this player', processed_at = now() where id = b.id;
      continue;
    end if;
    if player_locked(b.player_id, v_season) then continue; end if;

    select remaining into v_rem from v_team_budget where team_id = b.team_id and season = v_season;
    if b.amount > coalesce(v_rem, 0) then
      update waiver_bids set status = 'failed', note = 'Not enough budget left', processed_at = now() where id = b.id;
      continue;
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

-- Called every few minutes by the schedule. When a new NFL week has begun (Tuesday 12:00 AM Eastern):
-- process blind bids (if on) and copy every team's lineup forward.
create or replace function run_scheduled_waivers() returns int
language plpgsql security definer set search_path = public as $$
declare l record; v_week int; v_n int := 0;
begin
  for l in select id, current_season, waiver_blind_bid, last_rolled_season, last_rolled_week from leagues loop
    v_week := current_nfl_week(l.current_season);
    if l.last_rolled_season is distinct from l.current_season or coalesce(l.last_rolled_week, 0) < v_week then
      if l.waiver_blind_bid then perform process_waivers(l.id); end if;
      perform roll_lineups(l.id, l.current_season, v_week);
      update leagues set last_rolled_season = l.current_season, last_rolled_week = v_week where id = l.id;
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;

revoke all on function claim_free_agent(uuid, text, text)     from public, anon;
revoke all on function place_bid(uuid, text, int, text)       from public, anon;
revoke all on function cancel_bid(uuid)                       from public, anon;
revoke all on function drop_my_player(uuid)                   from public, anon;
revoke all on function process_waivers(uuid)                  from public, anon;
revoke all on function run_scheduled_waivers()                from public, anon, authenticated;
grant execute on function claim_free_agent(uuid, text, text), place_bid(uuid, text, int, text),
                          cancel_bid(uuid), drop_my_player(uuid), process_waivers(uuid) to authenticated;

-- Direct add/drop is now commissioner-only (GMs use Free agents / the Team tab so locks, limits and moves apply)
create or replace function add_player(p_team uuid, p_player text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_league uuid; v_id uuid;
begin
  v_league := team_league(p_team);
  if not is_commissioner(v_league) then raise exception 'Only the commissioner can add a player this way. Use Free agents.'; end if;
  insert into roster_entries (league_id, team_id, player_id, acquired_via)
  values (v_league, p_team, p_player, 'free_agent') returning id into v_id;
  return v_id;
end $$;

create or replace function drop_player(p_entry uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_re roster_entries;
begin
  select * into v_re from roster_entries where id = p_entry and active;
  if not found then raise exception 'Roster entry not found'; end if;
  if not is_commissioner(v_re.league_id) then raise exception 'Only the commissioner can drop a player this way. Use the Team tab.'; end if;
  update roster_entries set active = false where id = p_entry;
  delete from lineups lu
   where lu.team_id = v_re.team_id and lu.player_id = v_re.player_id
     and coalesce(player_game_kickoff(lu.player_id, lu.season, lu.week), 'infinity') > now();
end $$;

notify pgrst, 'reload schema';
