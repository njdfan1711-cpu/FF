-- =====================================================================
-- 11: NFL calendar, weekly lineups, and playoffs on NFL weeks 15 to 17
-- Run AFTER 10. Safe to run more than once.
--
-- A fantasy week runs Tuesday 12:00 AM Eastern to the next Tuesday 12:00 AM Eastern.
-- A player is LOCKED from his game's kickoff until the week turns over on Tuesday at midnight.
-- =====================================================================

-- ---------- calendar helpers ----------
create or replace function nfl_week_start(p_season int, p_week int) returns timestamptz
language sql stable as $$
  select ((date_trunc('week', (min(kickoff_time) at time zone 'America/New_York') - interval '1 day')
           + interval '1 day') at time zone 'America/New_York')
    from nfl_games where season = p_season and season_type = 2 and week = p_week
$$;

-- The week it is right now (1 before the season starts)
create or replace function current_nfl_week(p_season int) returns int
language sql stable as $$
  select coalesce(max(w.week), 1)
    from (select distinct week from nfl_games where season = p_season and season_type = 2) w
   where nfl_week_start(p_season, w.week) <= now()
$$;

-- True while this player's game this week has kicked off and the week has not turned over yet
create or replace function player_locked(p_player text, p_season int) returns boolean
language sql stable as $$
  select coalesce(bool_or(g.kickoff_time <= now()), false)
    from players pl
    join nfl_games g on g.season = p_season and g.season_type = 2
                    and g.week = current_nfl_week(p_season)
                    and pl.nfl_team in (g.home_abbr, g.away_abbr)
   where pl.id = p_player
$$;
grant execute on function nfl_week_start(int, int), current_nfl_week(int), player_locked(text, int) to authenticated;

-- ---------- lineups ----------
alter table lineups drop constraint if exists lineups_slot_check;
alter table lineups add constraint lineups_slot_check
  check (slot in ('QB','RB','WR','TE','FLEX','K','DEF','BN','IR'));

-- same lock rules as before, plus a switch the server uses when it copies a lineup forward
create or replace function enforce_lineup_rules() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_ko timestamptz;
begin
  if auth.uid() is null or current_setting('app.skip_lineup_lock', true) = '1'
     or is_commissioner(team_league(coalesce(new.team_id, old.team_id))) then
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
    if not exists (select 1 from roster_entries
                    where team_id = new.team_id and player_id = new.player_id and active) then
      raise exception 'That player is not on this roster';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

-- Copies last week's lineup forward (players still on the roster), everyone else to the bench.
create or replace function ensure_lineup(p_team uuid, p_season int, p_week int) returns int
language plpgsql security definer set search_path = public as $$
declare v_prev int; v_n int := 0; v_k int;
begin
  if auth.uid() is not null and not (owns_team(p_team) or is_commissioner(team_league(p_team))) then
    raise exception 'Not allowed';
  end if;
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

-- Saves a whole lineup at once: p_assign is {"<player id>": "<slot>"}. Unlisted players go to the bench.
create or replace function set_lineup(p_team uuid, p_season int, p_week int, p_assign jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare
  v_league uuid; v_slots jsonb; r record; v_n int := 0; v_slot text; v_cnt int; v_pos text; v_old text;
begin
  v_league := team_league(p_team);
  if not (owns_team(p_team) or is_commissioner(v_league)) then raise exception 'Not allowed'; end if;
  if p_week < 1 or p_week > 18 then raise exception 'Pick a week from 1 to 18'; end if;
  if p_week < current_nfl_week(p_season) and not is_commissioner(v_league) then
    raise exception 'That week is over, its lineup can''t be changed';
  end if;
  select roster_slots into v_slots from leagues where id = v_league;

  -- every assigned player must be on this roster, in a slot that fits the position
  for r in select key as pid, value #>> '{}' as slot from jsonb_each(p_assign) loop
    select pl.position into v_pos from roster_entries re join players pl on pl.id = re.player_id
     where re.team_id = p_team and re.player_id = r.pid and re.active;
    if not found then raise exception 'A player in this lineup is not on your roster'; end if;
    if r.slot not in ('QB','RB','WR','TE','FLEX','K','DEF','BN','IR') then raise exception 'Unknown slot %', r.slot; end if;
    if r.slot in ('QB','RB','WR','TE','K','DEF') and v_pos <> r.slot then
      raise exception 'A % can''t start in the % slot', v_pos, r.slot;
    end if;
    if r.slot = 'FLEX' and v_pos not in ('RB','WR','TE') then
      raise exception 'Only a RB, WR or TE can start at FLEX';
    end if;
  end loop;

  for v_slot in select unnest(array['QB','RB','WR','TE','FLEX','K','DEF','IR']) loop
    select count(*) into v_cnt from jsonb_each(p_assign) where value #>> '{}' = v_slot;
    if v_cnt > coalesce((v_slots ->> v_slot)::int, 0) then
      raise exception 'Too many players in % (your league allows %)', v_slot, coalesce((v_slots ->> v_slot)::int, 0);
    end if;
  end loop;

  perform ensure_lineup(p_team, p_season, p_week);

  for r in
    select re.player_id as pid, coalesce(p_assign ->> re.player_id, 'BN') as slot
      from roster_entries re where re.team_id = p_team and re.active
  loop
    select slot into v_old from lineups where team_id = p_team and season = p_season and week = p_week and player_id = r.pid;
    if v_old is distinct from r.slot then
      -- locks apply to everyone editing their OWN team, the commissioner included
      if owns_team(p_team) and coalesce(player_game_kickoff(r.pid, p_season, p_week), 'infinity') <= now() then
        raise exception 'Locked: % has already played this week', (select full_name from players where id = r.pid);
      end if;
      insert into lineups (team_id, season, week, player_id, slot) values (p_team, p_season, p_week, r.pid, r.slot)
      on conflict (team_id, season, week, player_id) do update set slot = excluded.slot;
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;

-- Everything a roster / matchup screen needs for one team and week
create or replace function lineup_view(p_team uuid, p_season int, p_week int)
returns table (player_id text, full_name text, "position" text, nfl_team text, slot text, entry_id uuid,
               locked boolean, kickoff_time timestamptz, game_status text, opp text, points numeric)
language sql stable security definer set search_path = public as $$
  with lg as (select league_id as id from teams where id = p_team),
  base as (
    select lu.player_id, lu.slot from lineups lu
     where lu.team_id = p_team and lu.season = p_season and lu.week = p_week
    union all
    select re.player_id, 'BN' from roster_entries re
     where re.team_id = p_team and re.active and p_week >= current_nfl_week(p_season)
       and not exists (select 1 from lineups lu where lu.team_id = p_team and lu.season = p_season
                          and lu.week = p_week and lu.player_id = re.player_id)
  )
  select pl.id, pl.full_name, pl.position, pl.nfl_team, b.slot,
         (select re.id from roster_entries re where re.team_id = p_team and re.player_id = pl.id and re.active),
         coalesce(g.kickoff_time <= now(), false), g.kickoff_time, g.status,
         case when g.id is null then null
              when g.home_abbr = pl.nfl_team then 'vs ' || g.away_abbr
              else '@ ' || g.home_abbr end,
         coalesce(pts.points, 0)
    from base b
    join players pl on pl.id = b.player_id
    left join nfl_games g on g.season = p_season and g.season_type = 2 and g.week = p_week
                         and pl.nfl_team in (g.home_abbr, g.away_abbr)
    left join v_player_week_points pts on pts.league_id = (select id from lg) and pts.player_id = pl.id
                                      and pts.season = p_season and pts.week = p_week
   where is_league_member((select id from lg))
$$;

-- Copies lineups forward for every team in a league (used when the week turns over)
create or replace function roll_lineups(p_league uuid, p_season int, p_week int) returns int
language plpgsql security definer set search_path = public as $$
declare t record; v_n int := 0;
begin
  if auth.uid() is not null and not is_commissioner(p_league) then raise exception 'Only the commissioner can do that'; end if;
  for t in select id from teams where league_id = p_league loop
    v_n := v_n + ensure_lineup(t.id, p_season, p_week);
  end loop;
  return v_n;
end $$;

revoke all on function ensure_lineup(uuid, int, int)       from public, anon;
revoke all on function set_lineup(uuid, int, int, jsonb)   from public, anon;
revoke all on function lineup_view(uuid, int, int)         from public, anon;
revoke all on function roll_lineups(uuid, int, int)        from public, anon;
grant execute on function ensure_lineup(uuid, int, int), set_lineup(uuid, int, int, jsonb),
                          lineup_view(uuid, int, int), roll_lineups(uuid, int, int) to authenticated;

-- ---------- playoffs are NFL weeks 15, 16, 17 (regular season = weeks 1 to 14) ----------
update leagues set regular_season_weeks = 14 where regular_season_weeks > 14;

create or replace function build_playoffs(p_league uuid, p_season int, p_force boolean default false)
returns int language plpgsql security definer set search_path = public as $$
declare v_reg int; v_n int; b text; r record; v_a uuid; v_b uuid;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can build the playoffs'; end if;
  select regular_season_weeks into v_reg from leagues where id = p_league;
  if (select count(*) from teams where league_id = p_league) <> 12 then
    raise exception 'The playoff format needs exactly 12 teams';
  end if;
  if v_reg > 14 then raise exception 'The regular season has to end by week 14, because the playoffs are NFL weeks 15 to 17.'; end if;
  if not exists (select 1 from matchups where league_id = p_league and season = p_season and bracket is null) then
    raise exception 'Build the regular-season schedule first';
  end if;
  if not p_force and exists (
       select 1 from v_matchup_results
        where league_id = p_league and season = p_season and bracket is null and not complete) then
    raise exception 'The regular season is not finished yet';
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

create or replace function advance_playoffs(p_league uuid, p_season int) returns int
language plpgsql security definer set search_path = public as $$
declare v_reg int; v_n int := 0; b text; r int; v_surv uuid[]; v_ok boolean;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can advance the playoffs'; end if;
  select regular_season_weeks into v_reg from leagues where id = p_league;

  foreach b in array array['championship', 'consolation'] loop
    select max(round) into r from matchups
     where league_id = p_league and season = p_season and bracket = b;
    if r is null or r >= 3 then continue; end if;

    select bool_and(v.complete) into v_ok
      from matchups m join v_matchup_results v on v.matchup_id = m.id
     where m.league_id = p_league and m.season = p_season and m.bracket = b and m.round = r;
    if not coalesce(v_ok, false) then continue; end if;

    select array_agg(x.team_id order by ps.seed) into v_surv
      from (
        select playoff_winner(m.id) as team_id
          from matchups m
         where m.league_id = p_league and m.season = p_season and m.bracket = b and m.round = r
        union
        select ps2.team_id
          from playoff_seeds ps2
         where r = 1 and ps2.league_id = p_league and ps2.season = p_season and ps2.bracket = b and ps2.seed <= 2
      ) x
      join playoff_seeds ps on ps.league_id = p_league and ps.season = p_season and ps.team_id = x.team_id;

    if r = 1 and array_length(v_surv, 1) = 4 then          -- reseed: best vs worst, 2nd vs 3rd
      insert into matchups (league_id, season, week, home_team_id, away_team_id, bracket, round) values
        (p_league, p_season, 16, v_surv[1], v_surv[4], b, 2),
        (p_league, p_season, 16, v_surv[2], v_surv[3], b, 2);
      v_n := v_n + 2;
    elsif r = 2 and array_length(v_surv, 1) = 2 then
      insert into matchups (league_id, season, week, home_team_id, away_team_id, bracket, round)
      values (p_league, p_season, 17, v_surv[1], v_surv[2], b, 3);
      v_n := v_n + 1;
    end if;
  end loop;

  if v_n > 0 then
    perform log_commissioner(p_league, 'playoffs_advanced', jsonb_build_object('season', p_season, 'games', v_n));
  end if;
  return v_n;
end $$;

notify pgrst, 'reload schema';
