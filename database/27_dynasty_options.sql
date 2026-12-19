-- =====================================================================
-- 27: More Dynasty options. Run AFTER 26. Safe to run more than once.
--   * Salary scales by draft round, for the startup draft and for offseason drafts (percent of the cap).
--   * A minimum salary and a minimum contract length.
--   * Rookie-only offseason drafts (uses each player's years of experience, filled in by "Load all NFL players").
--   * Franchise tags: each team gets a number of tags per offseason. A tag is a 1-year extension of an expiring contract
--     at a bigger raise than a normal extension.
-- All defaults keep today's behavior (tags are off, rookie-only is off).
-- =====================================================================

alter table players add column if not exists experience int;     -- NFL seasons played; 0 = rookie

alter table leagues add column if not exists dynasty_min_years int not null default 1;
alter table leagues add column if not exists dynasty_min_salary int not null default 1;
alter table leagues add column if not exists dynasty_startup_scale numeric[] not null default array[18,14,11,9,7,5.5,4.5,3.5,2.5,2,1.5,1]::numeric[];
alter table leagues add column if not exists dynasty_offseason_scale numeric[] not null default array[7,4.5,2.5,1.5]::numeric[];
alter table leagues add column if not exists dynasty_rookie_draft_only boolean not null default false;
alter table leagues add column if not exists dynasty_tags_per_team int not null default 0;
alter table leagues add column if not exists dynasty_tag_pct int not null default 50;
alter table leagues drop constraint if exists leagues_dyn_min_years_check;
alter table leagues add constraint leagues_dyn_min_years_check check (dynasty_min_years between 1 and 6 and dynasty_min_years <= dynasty_max_years);
alter table leagues drop constraint if exists leagues_dyn_min_salary_check;
alter table leagues add constraint leagues_dyn_min_salary_check check (dynasty_min_salary >= 0);
alter table leagues drop constraint if exists leagues_dyn_scales_check;
alter table leagues add constraint leagues_dyn_scales_check check (
  array_length(dynasty_startup_scale, 1) between 1 and 40 and array_length(dynasty_offseason_scale, 1) between 1 and 40);
alter table leagues drop constraint if exists leagues_dyn_tags_check;
alter table leagues add constraint leagues_dyn_tags_check check (dynasty_tags_per_team between 0 and 5 and dynasty_tag_pct between 0 and 300);

alter table dynasty_contracts add column if not exists tagged boolean not null default false;

-- ---------- salary by round, from the league's own scale ----------
create or replace function dynasty_slot_salary_row(l leagues, p_round int, p_startup boolean) returns int
language sql stable as $$
  select case when p_round is null then l.dynasty_min_salary
              else greatest(l.dynasty_min_salary, round(l.dynasty_cap * coalesce(
                     (case when p_startup then l.dynasty_startup_scale else l.dynasty_offseason_scale end)[p_round], 0) / 100)::int) end
$$;
create or replace function dynasty_slot_salary(p_league uuid, p_round int, p_startup boolean) returns int
language sql stable security definer set search_path = public as $$
  select dynasty_slot_salary_row(l, p_round, p_startup) from leagues l where l.id = p_league
$$;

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
      select new.id, re.player_id, dynasty_slot_salary_row(new, re.draft_round, true), new.current_season
        from roster_entries re where re.league_id = new.id and re.active
      on conflict do nothing;
    end if;
  end if;
  return new;
end $$;

create or replace function dynasty_on_add() returns trigger
language plpgsql security definer set search_path = public as $$
declare l leagues; v_sal int;
begin
  if not new.active then return new; end if;
  select * into l from leagues where id = new.league_id;
  if not l.dynasty_enabled then return new; end if;
  if new.acquired_via = 'draft' then
    select dp.price into v_sal from draft_picks dp
     where dp.league_id = new.league_id and dp.player_id = new.player_id and dp.team_id = new.team_id and dp.price is not null
     order by dp.created_at desc limit 1;
    if v_sal is null then
      v_sal := dynasty_slot_salary_row(l, new.draft_round, l.current_season <= l.dynasty_start_season);
    end if;
  elsif new.acquired_via = 'waiver' then
    select greatest(amount, l.dynasty_min_salary, 1) into v_sal from waiver_bids
     where team_id = new.team_id and player_id = new.player_id and status = 'pending' order by created_at desc limit 1;
  end if;
  insert into dynasty_contracts (league_id, player_id, salary, end_season)
  values (new.league_id, new.player_id, coalesce(v_sal, greatest(1, l.dynasty_min_salary)), l.current_season)
  on conflict (league_id, player_id) do update
    set salary = excluded.salary, end_season = excluded.end_season, years_chosen = false,
        signed_at = now(), next_salary = null, next_end = null, tagged = false;
  if (new.acquired_via = 'waiver' or (new.acquired_via = 'free_agent' and (auth.uid() is null or owns_team(new.team_id))))
     and dynasty_used(new.team_id, l.current_season) > l.dynasty_cap then
    raise exception 'Not enough salary cap space (cap %)', l.dynasty_cap;
  end if;
  return new;
end $$;

-- ---------- rookie-only offseason drafts ----------
-- true when this player may be drafted in this league's draft for p_season
create or replace function draft_player_allowed(p_league uuid, p_season int, p_player text) returns boolean
language sql stable security definer set search_path = public as $$
  select case when l.dynasty_enabled and l.dynasty_rookie_draft_only and p_season > coalesce(l.dynasty_start_season, p_season)
              then coalesce((select p.position = 'DEF' or p.experience = 0 from players p where p.id = p_player), false)
              else true end
    from leagues l where l.id = p_league
$$;

create or replace function available_players(p_league uuid, p_season int, p_q text default null,
                                             p_pos text default null, p_limit int default 60)
returns table (id text, full_name text, "position" text, nfl_team text, adp numeric)
language sql stable as $$
  select p.id, p.full_name, p.position, p.nfl_team, p.adp
    from players p
   where p.position in ('QB','RB','WR','TE','K','DEF')
     and (coalesce(p_pos, '') = '' or p.position = p_pos)
     and (coalesce(p_q, '') = '' or p.full_name ilike '%' || p_q || '%')
     and not exists (select 1 from roster_entries re
                      where re.league_id = p_league and re.player_id = p.id and re.active)
     and not exists (select 1 from draft_picks d
                      where d.league_id = p_league and d.season = p_season and d.player_id = p.id)
     and draft_player_allowed(p_league, p_season, p.id)
   order by p.adp nulls last, p.full_name
   limit least(coalesce(p_limit, 60), 200)
$$;

create or replace function draft_do_pick(p_league uuid, p_season int, p_player text) returns void
language plpgsql security definer set search_path = public as $$
declare v_cp draft_picks;
begin
  select * into v_cp from draft_picks
   where league_id = p_league and season = p_season and not is_keeper
     and player_id is null and overall is not null
   order by overall limit 1;
  if not found then raise exception 'There are no picks left in this draft'; end if;

  if not exists (select 1 from players where id = p_player and position in ('QB','RB','WR','TE','K','DEF')) then
    raise exception 'Unknown player';
  end if;
  if not draft_player_allowed(p_league, p_season, p_player) then
    raise exception 'This offseason draft is for rookies only';
  end if;
  if exists (select 1 from roster_entries where league_id = p_league and player_id = p_player and active)
     or exists (select 1 from draft_picks where league_id = p_league and season = p_season and player_id = p_player) then
    raise exception 'That player has already been taken';
  end if;

  update draft_picks set player_id = p_player where id = v_cp.id;
  delete from draft_queue where league_id = p_league and season = p_season and player_id = p_player;

  update draft_state
     set pick_started_at = now(), paused_remaining = null, updated_at = now(),
         status = case when exists (select 1 from draft_picks
                                     where league_id = p_league and season = p_season
                                       and not is_keeper and player_id is null and overall is not null)
                       then status else 'complete' end
   where league_id = p_league and season = p_season;
end $$;

create or replace function draft_auto_pick(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
declare v_cp draft_picks; v_rounds int; v_pid text;
begin
  select * into v_cp from draft_picks
   where league_id = p_league and season = p_season and not is_keeper
     and player_id is null and overall is not null
   order by overall limit 1;
  if not found then return; end if;
  select draft_rounds into v_rounds from leagues where id = p_league;

  select q.player_id into v_pid
    from draft_queue q
   where q.league_id = p_league and q.season = p_season and q.team_id = v_cp.team_id
     and draft_player_allowed(p_league, p_season, q.player_id)
     and not exists (select 1 from roster_entries re where re.league_id = p_league and re.player_id = q.player_id and re.active)
     and not exists (select 1 from draft_picks d where d.league_id = p_league and d.season = p_season and d.player_id = q.player_id)
   order by q.position limit 1;

  if v_pid is null then
    select p.id into v_pid
      from players p
     where p.position in ('QB','RB','WR','TE','K','DEF')
       and draft_player_allowed(p_league, p_season, p.id)
       and not exists (select 1 from roster_entries re where re.league_id = p_league and re.player_id = p.id and re.active)
       and not exists (select 1 from draft_picks d where d.league_id = p_league and d.season = p_season and d.player_id = p.id)
     order by case when p.position in ('K','DEF') and v_cp.round < v_rounds - 1 then 1 else 0 end,
              p.adp nulls last, p.full_name
     limit 1;
  end if;
  if v_pid is null then raise exception 'No players are available to draft'; end if;
  perform draft_do_pick(p_league, p_season, v_pid);
end $$;

-- auctions respect the rookie-only rule too
create or replace function auction_nominate(p_league uuid, p_season int, p_player text, p_amount int default null) returns void
language plpgsql security definer set search_path = public as $$
declare s auction_state; l leagues; v_amt int; v_max int;
begin
  perform auction_settle(p_league, p_season);
  select * into s from auction_state where league_id = p_league and season = p_season for update;
  if not found then raise exception 'The auction has not started'; end if;
  if not exists (select 1 from draft_state where league_id = p_league and season = p_season and status = 'in_progress') then
    raise exception 'The draft is not in progress';
  end if;
  if s.nominee_player_id is not null then raise exception 'A player is already up for bid'; end if;
  if s.nominating_team_id is null then raise exception 'Every roster is full'; end if;
  if not (owns_team(s.nominating_team_id) or is_commissioner(p_league)) then raise exception 'It is not your turn to nominate'; end if;
  select * into l from leagues where id = p_league;

  if not exists (select 1 from players where id = p_player and position in ('QB','RB','WR','TE','K','DEF')) then
    raise exception 'Unknown player';
  end if;
  if not draft_player_allowed(p_league, p_season, p_player) then raise exception 'This offseason draft is for rookies only'; end if;
  if exists (select 1 from roster_entries where league_id = p_league and player_id = p_player and active)
     or exists (select 1 from draft_picks where league_id = p_league and season = p_season and player_id = p_player) then
    raise exception 'That player has already been taken';
  end if;
  v_amt := coalesce(p_amount, l.auction_min_bid);
  v_max := auction_max_bid(p_league, p_season, s.nominating_team_id);
  if v_amt < l.auction_min_bid then raise exception 'The opening bid has to be at least %', l.auction_min_bid; end if;
  if v_amt > v_max then raise exception 'The most this team can bid is %', v_max; end if;

  update auction_state
     set nominee_player_id = p_player, current_bid = v_amt, bidder_team_id = s.nominating_team_id,
         bid_ends_at = clock_timestamp() + make_interval(secs => l.auction_bid_seconds),
         nomination_ends_at = null, updated_at = now()
   where league_id = p_league and season = p_season;
  insert into auction_bids (league_id, season, player_id, team_id, amount)
  values (p_league, p_season, p_player, s.nominating_team_id, v_amt);
end $$;

create or replace function auction_auto_nominate(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
declare s auction_state; l leagues; v_pid text; v_slots int;
begin
  select * into s from auction_state where league_id = p_league and season = p_season for update;
  if not found or s.nominee_player_id is not null or s.nominating_team_id is null then return; end if;
  select * into l from leagues where id = p_league;
  v_slots := auction_open_slots(p_league, p_season, s.nominating_team_id);
  select p.id into v_pid from players p
   where p.position in ('QB','RB','WR','TE','K','DEF')
     and draft_player_allowed(p_league, p_season, p.id)
     and not exists (select 1 from roster_entries re where re.league_id = p_league and re.player_id = p.id and re.active)
     and not exists (select 1 from draft_picks d where d.league_id = p_league and d.season = p_season and d.player_id = p.id)
   order by case when p.position in ('K','DEF') and v_slots > 2 then 1 else 0 end, p.adp nulls last, p.full_name
   limit 1;
  if v_pid is null then return; end if;
  update auction_state
     set nominee_player_id = v_pid, current_bid = l.auction_min_bid, bidder_team_id = s.nominating_team_id,
         bid_ends_at = clock_timestamp() + make_interval(secs => l.auction_bid_seconds),
         nomination_ends_at = null, updated_at = now()
   where league_id = p_league and season = p_season;
  insert into auction_bids (league_id, season, player_id, team_id, amount)
  values (p_league, p_season, v_pid, s.nominating_team_id, l.auction_min_bid);
end $$;

-- ---------- contracts: tags, minimum years ----------
drop function if exists dynasty_roster(uuid);
create or replace function dynasty_roster(p_team uuid)
returns table (player_id text, full_name text, "position" text, nfl_team text, salary int, end_season int,
               years_chosen boolean, can_choose boolean, next_salary int, next_end int, extend_salary int,
               tagged boolean, tag_salary int)
language sql stable security definer set search_path = public as $$
  select p.id, p.full_name, p.position, p.nfl_team, c.salary, c.end_season, c.years_chosen,
         not c.years_chosen and c.end_season >= l.current_season and now() <= greatest(c.signed_at + interval '7 days',
             coalesce((select min(kickoff_time) from nfl_games g where g.season = l.current_season and g.season_type = 2), c.signed_at)),
         c.next_salary, c.next_end,
         greatest(c.salary + 1, ceil(c.salary * (100 + l.dynasty_raise_pct) / 100.0)::int),
         c.tagged,
         greatest(c.salary + 1, ceil(c.salary * (100 + l.dynasty_tag_pct) / 100.0)::int)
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
  if p_years is null or p_years < l.dynasty_min_years or p_years > l.dynasty_max_years then
    raise exception 'Choose % to % years', l.dynasty_min_years, l.dynasty_max_years;
  end if;
  if not exists (select 1 from dynasty_roster(p_team) r where r.player_id = p_player and r.can_choose) then
    raise exception 'That contract''s length can no longer be changed';
  end if;
  update dynasty_contracts set end_season = l.current_season + p_years - 1, years_chosen = true
   where league_id = l.id and player_id = p_player;
end $$;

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
    update dynasty_contracts set next_salary = null, next_end = null, tagged = false where league_id = l.id and player_id = p_player;
    return;
  end if;
  if r.tagged then raise exception 'Remove the franchise tag before extending this player'; end if;
  if p_years < l.dynasty_min_years or p_years > l.dynasty_max_years then
    raise exception 'Choose % to % years', l.dynasty_min_years, l.dynasty_max_years;
  end if;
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

-- franchise tag: a 1-year extension at the tag raise. p_on = false takes the tag off again.
create or replace function dynasty_tag(p_team uuid, p_player text, p_on boolean default true) returns void
language plpgsql security definer set search_path = public as $$
declare l leagues; r record; v_next int; v_used int;
begin
  if not owns_team(p_team) then raise exception 'You can only tag your own players'; end if;
  select * into l from leagues where id = team_league(p_team);
  if l.dynasty_tags_per_team <= 0 then raise exception 'Franchise tags are not used in this league'; end if;
  if not l.dynasty_extensions_open then raise exception 'The extension window is closed'; end if;
  perform pg_advisory_xact_lock(hashtext(p_team::text));
  select * into r from dynasty_roster(p_team) x where x.player_id = p_player;
  if not found or r.end_season > l.current_season then raise exception 'Only expiring contracts can be tagged'; end if;
  if not p_on then
    update dynasty_contracts set next_salary = null, next_end = null, tagged = false
     where league_id = l.id and player_id = p_player and tagged;
    return;
  end if;
  if r.tagged then return; end if;
  if r.next_salary is not null then raise exception 'Cancel the extension before tagging this player'; end if;
  select count(*) into v_used from dynasty_roster(p_team) x where x.tagged;
  if v_used >= l.dynasty_tags_per_team then
    raise exception 'Your team has used all % franchise tag(s)', l.dynasty_tags_per_team;
  end if;
  select coalesce(sum(case when x.end_season > l.current_season then x.salary else coalesce(x.next_salary, 0) end), 0)
    into v_next from dynasty_roster(p_team) x where x.player_id <> p_player;
  v_next := v_next + coalesce((select sum(amount) from dynasty_dead_money
                                where team_id = p_team and season = l.current_season + 1), 0);
  if v_next + r.tag_salary > l.dynasty_cap then
    raise exception 'That tag would put next season over the cap (% of %)', v_next + r.tag_salary, l.dynasty_cap;
  end if;
  update dynasty_contracts set next_salary = r.tag_salary, next_end = l.current_season + 1, tagged = true
   where league_id = l.id and player_id = p_player;
end $$;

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
         next_salary = null, next_end = null, tagged = false where league_id = p_league and player_id = p_player;
  if not found then raise exception 'That player has no contract'; end if;
  perform log_commissioner(p_league, 'contract_edited', jsonb_build_object(
    'player', (select full_name from players where id = p_player), 'salary', p_salary, 'years', p_years));
end $$;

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
         next_salary = null, next_end = null, tagged = false where league_id = p_league and next_salary is not null;
  update leagues set current_season = l.current_season + 1, dynasty_extensions_open = false,
         draft_rounds = l.dynasty_offseason_rounds where id = p_league;
  perform set_config('app.skip_log', '0', true);
  perform log_commissioner(p_league, 'dynasty_season_started', jsonb_build_object('season', l.current_season + 1, 'released', v_n));
  return v_n;
end $$;

revoke all on function dynasty_roster(uuid), dynasty_set_years(uuid, text, int), dynasty_extend(uuid, text, int), dynasty_tag(uuid, text, boolean),
  dynasty_edit_contract(uuid, text, int, int), dynasty_next_season(uuid, boolean) from public, anon;
grant execute on function dynasty_roster(uuid), dynasty_set_years(uuid, text, int), dynasty_extend(uuid, text, int), dynasty_tag(uuid, text, boolean),
  dynasty_edit_contract(uuid, text, int, int), dynasty_next_season(uuid, boolean) to authenticated;
revoke all on function auction_nominate(uuid, int, text, int) from public, anon;
grant execute on function auction_nominate(uuid, int, text, int) to authenticated;
revoke all on function auction_auto_nominate(uuid, int), draft_do_pick(uuid, int, text), draft_auto_pick(uuid, int) from public, anon, authenticated;
grant execute on function available_players(uuid, int, text, text, int) to authenticated;

notify pgrst, 'reload schema';
