-- =====================================================================
-- 15: Player game logs, player search modes, and open free-agent claims after the weekly bid run
-- Run AFTER 14 (or after 13 if you haven't run 14 yet). Safe to run more than once.
--
-- How adds work now, in BOTH modes:
--   * Blind bidding ON:  GMs can bid on any free agent at any time (including players who are locked because
--     their game started). Bids settle Tuesday 12:00 AM Eastern, highest bid first. Once that run has finished,
--     every free agent who is not locked can simply be added (first come, first served, no cost) for the rest of the week.
--     A player locks when his game kicks off and opens up again at the next Tuesday 12:00 AM Eastern run.
--   * Blind bidding OFF: add any unlocked free agent right away.
-- =====================================================================

-- ---------- one player's week-by-week log ----------
-- Points use YOUR league's scoring. "proj" has no outside feed behind it: it is the player's
-- average fantasy points in his earlier games this season (blank for his first game).
create or replace function player_game_log(p_league uuid, p_player text, p_season int default null)
returns table (week int, kickoff_time timestamptz, status text, is_home boolean, opp text,
               team_score int, opp_score int, points numeric, proj numeric, stats jsonb)
language sql stable security definer set search_path = public as $$
  with lg as (
    select coalesce(p_season, current_season) as season, scoring_settings
      from leagues where id = p_league and is_league_member(p_league)
  ),
  pl as (select id, nfl_team from players where id = p_player),
  g as (
    select ng.id as game_id, ng.week, ng.kickoff_time, ng.status, ng.home_abbr, ng.away_abbr,
           ng.home_score, ng.away_score, (ng.home_abbr = pl.nfl_team) as is_home
      from nfl_games ng, pl, lg
     where ng.season = lg.season and ng.season_type = 2 and pl.nfl_team in (ng.home_abbr, ng.away_abbr)
  ),
  j as (
    select g.week, g.kickoff_time, g.status, g.is_home,
           case when g.is_home then g.away_abbr else g.home_abbr end as opp,
           case when g.is_home then g.home_score else g.away_score end as team_score,
           case when g.is_home then g.away_score else g.home_score end as opp_score,
           case when s.player_id is null then null
                else calc_fantasy_points(s, (select scoring_settings from lg)) end as points,
           case when s.player_id is null then null
                else to_jsonb(s) - 'game_id' - 'player_id' - 'updated_at' end as stats
      from g left join player_game_stats s on s.game_id = g.game_id and s.player_id = p_player
  )
  select j.week, j.kickoff_time, j.status, j.is_home, j.opp, j.team_score, j.opp_score, j.points,
         round(avg(j.points) over (order by j.week rows between unbounded preceding and 1 preceding), 2),
         j.stats
    from j order by j.week
$$;
grant execute on function player_game_log(uuid, text, int) to authenticated;

-- ---------- player search with three views ----------
--   'available': free agents, A to Z      'stats': free agents, most season points first      'all': everyone, A to Z
create or replace function player_list(p_league uuid, p_q text default null, p_pos text default null,
                                       p_mode text default 'stats', p_limit int default 100, p_offset int default 0)
returns table (id text, full_name text, "position" text, nfl_team text, locked boolean,
               season_points numeric, owner_team_id uuid)
language sql stable security definer set search_path = public as $$
  select x.id, x.full_name, x.position, x.nfl_team, x.locked, x.sp, x.owner
    from (
      select p.id, p.full_name, p.position, p.nfl_team, player_locked(p.id, l.current_season) as locked,
             coalesce((select sum(pts.points) from v_player_week_points pts
                        where pts.league_id = p_league and pts.player_id = p.id and pts.season = l.current_season), 0) as sp,
             (select re.team_id from roster_entries re
               where re.league_id = p_league and re.player_id = p.id and re.active limit 1) as owner
        from players p
        join leagues l on l.id = p_league
       where is_league_member(p_league)
         and p.position in ('QB', 'RB', 'WR', 'TE', 'K', 'DEF')
         and (p_q is null or p.full_name ilike '%' || p_q || '%')
         and (p_pos is null or p.position = p_pos)
    ) x
   where p_mode = 'all' or x.owner is null
   order by case when p_mode = 'stats' then x.sp end desc nulls last, x.full_name
   limit least(coalesce(p_limit, 100), 300) offset greatest(coalesce(p_offset, 0), 0)
$$;
grant execute on function player_list(uuid, text, text, text, int, int) to authenticated;

-- ---------- adds ----------
-- a "waiver" add is one that was won with a bid; plain adds are free agent adds
create or replace function _execute_add(p_team uuid, p_player text, p_drop text, p_amount int) returns void
language plpgsql security definer set search_path = public as $$
declare v_league uuid; v_season int; v_cnt int; v_limit int; v_drop_entry uuid;
begin
  select t.league_id, l.current_season into v_league, v_season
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
  values (v_league, p_team, p_player, case when p_amount is not null then 'waiver' else 'free_agent' end);

  insert into transactions (league_id, season, team_id, kind, player_in, player_out, amount)
  values (v_league, v_season, p_team, case when p_drop is null then 'add' else 'add_drop' end, p_player, p_drop, p_amount);
end $$;
revoke all on function _execute_add(uuid, text, text, int) from public, anon, authenticated;

-- Direct add of an unlocked free agent. Works in both modes. With blind bidding on, it is closed only for the
-- few minutes between the new week starting and the weekly bid run finishing.
create or replace function claim_free_agent(p_team uuid, p_player text, p_drop text default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_league uuid; v_blind boolean; v_cs int; v_ls int; v_lw int;
begin
  v_league := team_league(p_team);
  if not owns_team(p_team) then raise exception 'You can only add players to your own team'; end if;
  select waiver_blind_bid, current_season, last_rolled_season, last_rolled_week
    into v_blind, v_cs, v_ls, v_lw from leagues where id = v_league;
  if v_blind and v_lw is not null and (v_ls is distinct from v_cs or v_lw < current_nfl_week(v_cs)) then
    raise exception 'This week''s bids are still being settled. Try again in a few minutes.';
  end if;
  perform _execute_add(p_team, p_player, p_drop, null);
end $$;

-- Bids can now go on ANY free agent, including players who are locked right now (they open at Tuesday midnight)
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
  if p_drop is not null and not exists (select 1 from roster_entries where team_id = p_team and player_id = p_drop and active) then
    raise exception 'The player you chose to drop is not on your roster';
  end if;

  update waiver_bids set status = 'cancelled', processed_at = now()
   where team_id = p_team and player_id = p_player and status = 'pending';
  insert into waiver_bids (league_id, season, team_id, player_id, drop_player_id, amount)
  values (v_league, v_season, p_team, p_player, p_drop, p_amount) returning id into v_id;
  return v_id;
end $$;

-- Commissioner: run the weekly job for this league right now (settle bids, copy lineups, mark the week done)
create or replace function settle_waivers_now(p_league uuid) returns int
language plpgsql security definer set search_path = public as $$
declare v_cs int; v_won int := 0; v_week int;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can do that'; end if;
  select current_season into v_cs from leagues where id = p_league;
  v_week := current_nfl_week(v_cs);
  if (select waiver_blind_bid from leagues where id = p_league) then v_won := process_waivers(p_league); end if;
  perform roll_lineups(p_league, v_cs, v_week);
  update leagues set last_rolled_season = v_cs, last_rolled_week = v_week where id = p_league;
  return v_won;
end $$;
revoke all on function settle_waivers_now(uuid) from public, anon;
grant execute on function settle_waivers_now(uuid) to authenticated;

notify pgrst, 'reload schema';
