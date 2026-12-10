-- =====================================================================
-- 23: "Start 'em once" mode (optional, off by default).
-- Run AFTER 22. Safe to run more than once.
--
-- No draft and no rosters. Each week every GM fills the starting slots with any NFL players. A GM can use a player in
-- only one week per season. Different GMs can use the same player.
--   * Default: no schedule. Weekly points add up; weeks 15-17 are the usual two playoff brackets.
--   * Option: head-to-head (normal schedule and standings).
--   * Option: guillotine (file 22 rules: lowest score is cut each week).
--   * A pick locks at the player's kickoff. Other GMs can't see it before then.
-- =====================================================================

alter table leagues add column if not exists once_enabled boolean not null default false;
alter table leagues add column if not exists once_head_to_head boolean not null default false;
alter table leagues drop constraint if exists leagues_once_format_check;
alter table leagues add constraint leagues_once_format_check check (not (once_head_to_head and guillotine_enabled));

create or replace function team_is_once(p_team uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select l.once_enabled from teams t join leagues l on l.id = t.league_id where t.id = p_team), false)
$$;

-- ---------- switching the mode ----------
create or replace function once_mode_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not new.once_enabled then new.once_head_to_head := false; end if;
  if new.once_enabled is distinct from old.once_enabled then
    if exists (select 1 from lineups lu join teams t on t.id = lu.team_id
                where t.league_id = new.id and lu.season = new.current_season
                  and player_game_kickoff(lu.player_id, lu.season, lu.week) <= now()) then
      raise exception 'Lineups have already played this season, so the format can''t be switched. Change it next season or use a new league.';
    end if;
    delete from lineups lu using teams t
     where t.id = lu.team_id and t.league_id = new.id and lu.season = new.current_season;
  end if;
  return new;
end $$;
drop trigger if exists once_mode_change on leagues;
create trigger once_mode_change before update on leagues for each row execute function once_mode_change();

-- ---------- the pick rules ----------
create or replace function enforce_lineup_rules() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_ko timestamptz; v_once boolean; v_pos text; v_name text; v_used int; v_max int; v_cnt int; v_skip boolean;
begin
  v_once := team_is_once(coalesce(new.team_id, old.team_id));
  v_skip := coalesce(current_setting('app.skip_lineup_lock', true), '') = '1';

  -- these apply to everyone, the commissioner included
  if v_once and tg_op in ('INSERT', 'UPDATE') then
    perform pg_advisory_xact_lock(hashtext(new.team_id::text));
    select position, full_name into v_pos, v_name from players where id = new.player_id;
    if new.slot not in ('QB','RB','WR','TE','FLEX','K','DEF') then
      raise exception 'This format has starting slots only (no bench or IR)';
    end if;
    if (new.slot = 'FLEX' and v_pos not in ('RB','WR','TE')) or (new.slot <> 'FLEX' and v_pos is distinct from new.slot) then
      raise exception '% is a % and can''t start in the % slot', v_name, v_pos, new.slot;
    end if;
    select week into v_used from lineups
     where team_id = new.team_id and season = new.season and player_id = new.player_id and week <> new.week
     order by week limit 1;
    if found then
      raise exception '% is already used: he is in this team''s Week % lineup', v_name, v_used;
    end if;
    if not v_skip then
      select coalesce((l.roster_slots ->> new.slot)::int, 0) into v_max
        from teams t join leagues l on l.id = t.league_id where t.id = new.team_id;
      select count(*) into v_cnt from lineups
       where team_id = new.team_id and season = new.season and week = new.week and slot = new.slot and player_id <> new.player_id;
      if v_cnt >= v_max then raise exception 'Too many players in % (your league allows %)', new.slot, v_max; end if;
    end if;
  end if;

  if auth.uid() is null or v_skip or is_commissioner(team_league(coalesce(new.team_id, old.team_id))) then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    v_ko := player_game_kickoff(old.player_id, old.season, old.week);
    if v_ko is not null and v_ko <= now() then
      raise exception 'Locked: that player''s game has already kicked off';
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_ko := player_game_kickoff(new.player_id, new.season, new.week);
    if v_ko is not null and v_ko <= now() then
      raise exception 'Locked: that player''s game has already kicked off';
    end if;
    if v_once then
      if team_eliminated(new.team_id) then raise exception 'This team has been eliminated'; end if;
    elsif not exists (select 1 from roster_entries
                    where team_id = new.team_id and player_id = new.player_id and active) then
      raise exception 'That player is not on this roster';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

-- Saves one week of picks: p_assign is {"<player id>": "<slot>"} and is the whole lineup for that week.
create or replace function once_set_lineup(p_team uuid, p_season int, p_week int, p_assign jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare r record; v_name text; v_n int;
begin
  if not owns_team(p_team) then raise exception 'You can only make picks for your own team'; end if;
  if not team_is_once(p_team) then raise exception 'This league is not in Start ''em once mode'; end if;
  if p_week < 1 or p_week > 17 then raise exception 'Pick a week from 1 to 17'; end if;
  if p_week < current_nfl_week(p_season) then raise exception 'That week is over, its picks can''t be changed'; end if;
  if team_eliminated(p_team) then raise exception 'Your team has been eliminated'; end if;
  perform pg_advisory_xact_lock(hashtext(p_team::text));

  -- picks whose game has started must stay exactly as they are
  for r in select player_id, slot from lineups where team_id = p_team and season = p_season and week = p_week
            and player_game_kickoff(player_id, p_season, p_week) <= now() loop
    if (p_assign ->> r.player_id) is distinct from r.slot then
      raise exception 'Locked: % has already played this week', (select full_name from players where id = r.player_id);
    end if;
  end loop;

  delete from lineups where team_id = p_team and season = p_season and week = p_week
     and coalesce(player_game_kickoff(player_id, p_season, p_week), 'infinity') > now();

  for r in select key as pid, value #>> '{}' as slot from jsonb_each(p_assign) loop
    select full_name into v_name from players where id = r.pid;
    if not found then raise exception 'Unknown player'; end if;
    continue when exists (select 1 from lineups where team_id = p_team and season = p_season and week = p_week and player_id = r.pid);
    if player_game_kickoff(r.pid, p_season, p_week) <= now() then
      raise exception 'Locked: %''s game has already kicked off', v_name;
    end if;
    if player_game_kickoff(r.pid, p_season, p_week) is null
       and exists (select 1 from nfl_games where season = p_season and season_type = 2 and week = p_week) then
      raise exception '% has no game in Week %', v_name, p_week;
    end if;
    insert into lineups (team_id, season, week, player_id, slot) values (p_team, p_season, p_week, r.pid, r.slot);
  end loop;

  select count(*) into v_n from lineups where team_id = p_team and season = p_season and week = p_week;
  return v_n;
end $$;
revoke all on function once_set_lineup(uuid, int, int, jsonb) from public, anon;
grant execute on function once_set_lineup(uuid, int, int, jsonb) to authenticated;

-- The pick list. used_week is set when this team already has the player in a different week.
create or replace function once_player_pool(p_team uuid, p_season int, p_week int, p_q text default null,
                                            p_slot text default null, p_limit int default 60)
returns table (id text, full_name text, "position" text, nfl_team text, opp text, kickoff_time timestamptz,
               locked boolean, no_game boolean, injury_status text, injury_note text, season_points numeric, used_week int)
language sql stable security definer set search_path = public as $$
  with lg as (select league_id as id from teams where teams.id = p_team and (owns_team(p_team) or is_commissioner(league_id))),
  x as (
    select p.id, p.full_name, p.position, p.nfl_team,
           case when g.id is null then null when g.home_abbr = p.nfl_team then 'vs ' || g.away_abbr else '@ ' || g.home_abbr end as opp,
           g.kickoff_time,
           coalesce(g.kickoff_time <= now(), false) as locked,
           (g.id is null and exists (select 1 from nfl_games y where y.season = p_season and y.season_type = 2 and y.week = p_week)) as no_game,
           p.injury_status, p.injury_note,
           coalesce((select sum(pts.points) from v_player_week_points pts
                      where pts.league_id = lg.id and pts.player_id = p.id and pts.season = p_season), 0) as sp,
           (select min(lu.week) from lineups lu where lu.team_id = p_team and lu.season = p_season
               and lu.player_id = p.id and lu.week <> p_week) as used_week
      from lg
      join players p on p.position in ('QB','RB','WR','TE','K','DEF') and p.nfl_team is not null
      left join nfl_games g on g.season = p_season and g.season_type = 2 and g.week = p_week
                           and p.nfl_team in (g.home_abbr, g.away_abbr)
     where (p_slot is null or p.position = p_slot or (p_slot = 'FLEX' and p.position in ('RB','WR','TE')))
       and (nullif(btrim(p_q), '') is null or p.full_name ilike '%' || btrim(p_q) || '%')
  )
  select * from x
   order by (used_week is not null or locked or no_game), sp desc, full_name
   limit least(coalesce(p_limit, 60), 300)
$$;
revoke all on function once_player_pool(uuid, int, int, text, text, int) from public, anon;
grant execute on function once_player_pool(uuid, int, int, text, text, int) to authenticated;

-- ---------- picks stay secret until kickoff ----------
create or replace function lineup_visible(p_team uuid, p_season int, p_week int, p_player text) returns boolean
language sql stable security definer set search_path = public as $$
  select not team_is_once(p_team) or owns_team(p_team) or p_week < current_nfl_week(p_season)
         or coalesce(player_game_kickoff(p_player, p_season, p_week) <= now(), false)
$$;

drop policy if exists lineups_read on lineups;
drop policy if exists lineups_write on lineups;
drop policy if exists lineups_insert on lineups;
drop policy if exists lineups_update on lineups;
drop policy if exists lineups_delete on lineups;
create policy lineups_read on lineups for select to authenticated
  using (is_league_member(team_league(team_id)) and lineup_visible(team_id, season, week, player_id));
create policy lineups_insert on lineups for insert to authenticated
  with check (owns_team(team_id) or is_commissioner(team_league(team_id)));
create policy lineups_update on lineups for update to authenticated
  using (owns_team(team_id) or is_commissioner(team_league(team_id)))
  with check (owns_team(team_id) or is_commissioner(team_league(team_id)));
create policy lineups_delete on lineups for delete to authenticated
  using (owns_team(team_id) or is_commissioner(team_league(team_id)));

create or replace function lineup_view(p_team uuid, p_season int, p_week int)
returns table (player_id text, full_name text, "position" text, nfl_team text, slot text, entry_id uuid,
               locked boolean, kickoff_time timestamptz, game_status text, opp text, points numeric,
               injury_status text, injury_note text, on_bye boolean)
language sql stable security definer set search_path = public as $$
  with lg as (select t.league_id as id, l.ir_enabled, l.once_enabled from teams t join leagues l on l.id = t.league_id where t.id = p_team),
  base as (
    select lu.player_id, lu.slot from lineups lu
     where lu.team_id = p_team and lu.season = p_season and lu.week = p_week
       and lineup_visible(p_team, p_season, p_week, lu.player_id)
    union all
    select re.player_id, 'BN' from roster_entries re
     where re.team_id = p_team and re.active and p_week >= current_nfl_week(p_season)
       and not (select once_enabled from lg)
       and not exists (select 1 from lineups lu where lu.team_id = p_team and lu.season = p_season
                          and lu.week = p_week and lu.player_id = re.player_id)
  )
  select pl.id, pl.full_name, pl.position, pl.nfl_team,
         case when b.slot = 'IR' and not (select ir_enabled from lg) then 'BN' else b.slot end,
         (select re.id from roster_entries re where re.team_id = p_team and re.player_id = pl.id and re.active
             and not (select once_enabled from lg)),
         coalesce(g.kickoff_time <= now(), false), g.kickoff_time, g.status,
         case when g.id is null then null
              when g.home_abbr = pl.nfl_team then 'vs ' || g.away_abbr
              else '@ ' || g.home_abbr end,
         coalesce(pts.points, 0),
         pl.injury_status, pl.injury_note,
         (g.id is null and pl.nfl_team is not null
            and exists (select 1 from nfl_games x where x.season = p_season and x.season_type = 2 and x.week = p_week))
    from base b
    join players pl on pl.id = b.player_id
    left join nfl_games g on g.season = p_season and g.season_type = 2 and g.week = p_week
                         and pl.nfl_team in (g.home_abbr, g.away_abbr)
    left join v_player_week_points pts on pts.league_id = (select id from lg) and pts.player_id = pl.id
                                      and pts.season = p_season and pts.week = p_week
   where is_league_member((select id from lg))
$$;

-- no lineups are copied forward in this format
create or replace function ensure_lineup(p_team uuid, p_season int, p_week int) returns int
language plpgsql security definer set search_path = public as $$
declare v_prev int; v_n int := 0; v_k int;
begin
  if auth.uid() is not null and not (owns_team(p_team) or is_commissioner(team_league(p_team))) then
    raise exception 'Not allowed';
  end if;
  if team_is_once(p_team) then return 0; end if;
  perform set_config('app.skip_lineup_lock', '1', true);

  select max(week) into v_prev from lineups where team_id = p_team and season = p_season and week < p_week;
  if v_prev is not null and not exists (select 1 from lineups where team_id = p_team and season = p_season and week = p_week) then
    insert into lineups (team_id, season, week, player_id, slot)
    select lu.team_id, lu.season, p_week, lu.player_id, lu.slot
      from lineups lu
      join roster_entries re on re.team_id = lu.team_id and re.player_id = lu.player_id and re.active
     where lu.team_id = p_team and lu.season = p_season and lu.week = v_prev
    on conflict do nothing;
    get diagnostics v_n = row_count;
  end if;

  insert into lineups (team_id, season, week, player_id, slot)
  select re.team_id, p_season, p_week, re.player_id, 'BN'
    from roster_entries re
   where re.team_id = p_team and re.active
     and not exists (select 1 from lineups lu where lu.team_id = p_team and lu.season = p_season
                        and lu.week = p_week and lu.player_id = re.player_id)
  on conflict do nothing;
  get diagnostics v_k = row_count;
  perform set_config('app.skip_lineup_lock', '0', true);
  return v_n + v_k;
end $$;

-- ---------- commissioner fixes to past weeks ----------
create or replace function commissioner_set_week_lineup(p_team uuid, p_season int, p_week int, p_assign jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_league uuid; v_slots jsonb; v_ir boolean; v_once boolean; r record; v_pos text; v_slot text; v_cnt int; v_max int;
  v_n int := 0; v_old text; v_name text;
begin
  v_league := team_league(p_team);
  if v_league is null then raise exception 'Team not found'; end if;
  if not is_commissioner(v_league) then raise exception 'Only the commissioner can edit a lineup after the fact'; end if;
  if p_week < 1 or p_week > 18 then raise exception 'Pick a week from 1 to 18'; end if;
  select roster_slots, ir_enabled, once_enabled into v_slots, v_ir, v_once from leagues where id = v_league;
  if v_once and p_week >= current_nfl_week(p_season) then
    raise exception 'Picks are secret until kickoff, so only finished weeks can be edited';
  end if;

  for r in select key as pid, value #>> '{}' as slot from jsonb_each(p_assign) loop
    select pl.position, pl.full_name into v_pos, v_name from players pl where pl.id = r.pid;
    if not found then raise exception 'Unknown player in this lineup'; end if;
    if r.slot not in ('QB','RB','WR','TE','FLEX','K','DEF','BN','IR') then raise exception 'Unknown slot %', r.slot; end if;
    if r.slot = 'IR' and not v_ir then raise exception 'The IR spot is turned off in this league'; end if;
    if r.slot in ('QB','RB','WR','TE','K','DEF') and v_pos <> r.slot then
      raise exception '% is a % and can''t start in the % slot', v_name, v_pos, r.slot;
    end if;
    if r.slot = 'FLEX' and v_pos not in ('RB','WR','TE') then
      raise exception '% can''t start at FLEX (only RB, WR or TE)', v_name;
    end if;
    if not v_once and exists (select 1 from lineups lu join teams t on t.id = lu.team_id
                where t.league_id = v_league and lu.season = p_season and lu.week = p_week
                  and lu.team_id <> p_team and lu.player_id = r.pid) then
      raise exception '% is already in another team''s lineup that week', v_name;
    end if;
  end loop;

  for v_slot in select unnest(array['QB','RB','WR','TE','FLEX','K','DEF','IR']) loop
    select count(*) into v_cnt from jsonb_each(p_assign) where value #>> '{}' = v_slot;
    v_max := case when v_slot = 'IR' and not v_ir then 0 else coalesce((v_slots ->> v_slot)::int, 0) end;
    if v_cnt > v_max then
      raise exception 'Too many players in % (your league allows %)', v_slot, v_max;
    end if;
  end loop;

  perform set_config('app.skip_lineup_lock', '1', true);

  select count(*) into v_cnt from lineups lu
   where lu.team_id = p_team and lu.season = p_season and lu.week = p_week and not jsonb_exists(p_assign, lu.player_id);
  v_n := v_cnt;
  delete from lineups lu
   where lu.team_id = p_team and lu.season = p_season and lu.week = p_week and not jsonb_exists(p_assign, lu.player_id);

  for r in select key as pid, value #>> '{}' as slot from jsonb_each(p_assign) loop
    select slot into v_old from lineups where team_id = p_team and season = p_season and week = p_week and player_id = r.pid;
    if v_old is distinct from r.slot then
      insert into lineups (team_id, season, week, player_id, slot) values (p_team, p_season, p_week, r.pid, r.slot)
      on conflict (team_id, season, week, player_id) do update set slot = excluded.slot;
      v_n := v_n + 1;
    end if;
  end loop;
  perform set_config('app.skip_lineup_lock', '0', true);

  if v_n > 0 then
    perform log_commissioner(v_league, 'lineup_edited', jsonb_build_object(
      'team', (select name from teams where id = p_team), 'season', p_season, 'week', p_week, 'changes', v_n));
  end if;
  return v_n;
end $$;

-- ---------- no rosters, bids or trades in this format ----------
create or replace function once_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_league uuid;
begin
  if tg_table_name = 'roster_entries' then
    if not new.active then return new; end if;
    v_league := new.league_id;
  elsif tg_table_name = 'waiver_bids' then v_league := team_league(new.team_id);
  else v_league := team_league(new.proposer_team_id);
  end if;
  if (select once_enabled from leagues where id = v_league) then
    raise exception 'Start ''em once leagues have no rosters, bids or trades';
  end if;
  return new;
end $$;
drop trigger if exists once_guard on roster_entries;
create trigger once_guard before insert on roster_entries for each row execute function once_guard();
drop trigger if exists once_guard on waiver_bids;
create trigger once_guard before insert on waiver_bids for each row execute function once_guard();
drop trigger if exists once_guard on trades;
create trigger once_guard before insert on trades for each row execute function once_guard();

-- ---------- points standings and playoffs ----------
create or replace view v_points_standings with (security_invoker = true) as
select v.league_id, v.season, v.team_id, sum(v.points) as points_for, max(v.points) as best_week
  from v_team_week_points v join leagues l on l.id = v.league_id
 where v.week <= l.regular_season_weeks
 group by v.league_id, v.season, v.team_id;
grant select on v_points_standings to authenticated;
grant all on v_points_standings to service_role;

-- Seeding: points-only leagues use total points (then best single week); everyone else uses record.
create or replace function playoff_ranking(p_league uuid, p_season int)
returns table (rank int, team_id uuid)
language sql stable security definer set search_path = public as $$
  with l as (select once_enabled and not once_head_to_head as points_only from leagues where id = p_league)
  select (row_number() over (
            order by case when l.points_only then 0 else
                       (coalesce(s.wins, 0) + 0.5 * coalesce(s.ties, 0))::numeric
                       / greatest(1, coalesce(s.wins, 0) + coalesce(s.losses, 0) + coalesce(s.ties, 0)) end desc,
                     case when l.points_only then coalesce(p.points_for, 0) else coalesce(s.points_for, 0) end desc,
                     case when l.points_only then coalesce(p.best_week, 0) else 0 end desc,
                     t.created_at, t.id))::int,
         t.id
    from teams t
    cross join l
    left join v_standings s on s.team_id = t.id and s.league_id = p_league and s.season = p_season
    left join v_points_standings p on p.team_id = t.id and p.league_id = p_league and p.season = p_season
   where t.league_id = p_league
$$;

create or replace function build_playoffs(p_league uuid, p_season int, p_force boolean default false)
returns int language plpgsql security definer set search_path = public as $$
declare v_reg int; v_n int; b text; r record; v_a uuid; v_b uuid; v_points boolean; v_guil boolean;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can build the playoffs'; end if;
  select regular_season_weeks, once_enabled and not once_head_to_head, guillotine_enabled
    into v_reg, v_points, v_guil from leagues where id = p_league;
  if v_guil then raise exception 'Guillotine leagues have no playoffs'; end if;
  if (select count(*) from teams where league_id = p_league) <> 12 then
    raise exception 'The playoff format needs exactly 12 teams';
  end if;
  if v_reg > 14 then raise exception 'The regular season has to end by week 14, because the playoffs are NFL weeks 15 to 17.'; end if;
  if v_points then
    if not p_force and not coalesce((select complete from v_week_complete where season = p_season and week = v_reg), false) then
      raise exception 'The regular season is not finished yet';
    end if;
  else
    if not exists (select 1 from matchups where league_id = p_league and season = p_season and bracket is null) then
      raise exception 'Build the regular-season schedule first';
    end if;
    if not p_force and exists (
         select 1 from v_matchup_results
          where league_id = p_league and season = p_season and bracket is null and not complete) then
      raise exception 'The regular season is not finished yet';
    end if;
  end if;

  delete from matchups where league_id = p_league and season = p_season and bracket is not null;
  delete from playoff_seeds where league_id = p_league and season = p_season;

  insert into playoff_seeds (league_id, season, bracket, seed, team_id, reg_rank)
  select p_league, p_season,
         case when rank <= 6 then 'championship' else 'consolation' end,
         case when rank <= 6 then rank else rank - 6 end,
         team_id, rank
    from playoff_ranking(p_league, p_season);

  v_n := 0;
  foreach b in array array['championship', 'consolation'] loop
    for r in select * from (values (3, 6), (4, 5)) as x(hi, lo) loop
      select team_id into v_a from playoff_seeds where league_id = p_league and season = p_season and bracket = b and seed = r.hi;
      select team_id into v_b from playoff_seeds where league_id = p_league and season = p_season and bracket = b and seed = r.lo;
      insert into matchups (league_id, season, week, home_team_id, away_team_id, bracket, round)
      values (p_league, p_season, 15, v_a, v_b, b, 1);
      v_n := v_n + 1;
    end loop;
  end loop;

  perform log_commissioner(p_league, 'playoffs_built', jsonb_build_object('season', p_season));
  return v_n;
end $$;

notify pgrst, 'reload schema';
