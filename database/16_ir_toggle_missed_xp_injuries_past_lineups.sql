-- =====================================================================
-- 16: IR on/off switch, missed extra point scoring, player injury flags,
--     bye-week flag, Players search that finds rostered players, and
--     commissioner editing of past-week lineups.
-- Run AFTER 15 (and after 14 if you have run it). Safe to run more than once.
-- Nothing changes in your scores until you set a value for "Extra point missed".
-- =====================================================================

-- ---------- 1. IR spot is a switch, OFF by default ----------
alter table leagues add column if not exists ir_enabled boolean not null default false;

-- With IR off, the IR slot does not count toward the roster limit.
create or replace function roster_limit(p_league uuid) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(value::int) filter (where key <> 'IR' or l.ir_enabled), 0)::int
    from leagues l, jsonb_each_text(l.roster_slots) where l.id = p_league
$$;
grant execute on function roster_limit(uuid) to authenticated;

-- ---------- 2. Missed extra points ----------
alter table player_game_stats add column if not exists xp_att int not null default 0;

-- Same scoring as file 08, plus: (extra points attempted - made) x the "xp_miss" setting (default 0).
-- Games loaded before this file have no attempt count, so they score no miss until you pull that week again.
create or replace function calc_fantasy_points(s player_game_stats, sc jsonb) returns numeric
language sql immutable as $$
  select round(
      s.pass_yds * coalesce((sc->>'pass_yd')::numeric,  0.04)
    + s.pass_td  * coalesce((sc->>'pass_td')::numeric,  4)
    + s.pass_int * coalesce((sc->>'pass_int')::numeric, -2)
    + s.pass_sacked * coalesce((sc->>'pass_sack')::numeric, 0)
    + s.rush_att * coalesce((sc->>'rush_att')::numeric, 0)
    + s.rush_yds * coalesce((sc->>'rush_yd')::numeric,  0.1)
    + s.rush_td  * coalesce((sc->>'rush_td')::numeric,  6)
    + s.rec      * coalesce((sc->>'rec')::numeric,      1)
    + s.rec_yds  * coalesce((sc->>'rec_yd')::numeric,   0.1)
    + s.rec_td   * coalesce((sc->>'rec_td')::numeric,   6)
    + s.fum_lost * coalesce((sc->>'fum_lost')::numeric, -2)
    + s.fg_made  * coalesce((sc->>'fg')::numeric,       3)
    + s.fg_yds   * coalesce((sc->>'fg_yd')::numeric,    0)
    + s.fg_40_49   * coalesce((sc->>'fg_bonus_40')::numeric, 0)
    + s.fg_50_plus * coalesce((sc->>'fg_bonus_50')::numeric, 0)
    + (s.fg_att - s.fg_made) * coalesce((sc->>'fg_miss')::numeric, -1)
    + s.xp_made  * coalesce((sc->>'xp')::numeric,       1)
    + greatest(s.xp_att - s.xp_made, 0) * coalesce((sc->>'xp_miss')::numeric, 0)
    + case when s.pass_yds >= 300 then coalesce((sc->>'bonus_pass_300')::numeric, 0) else 0 end
    + case when s.rush_yds >= 100 then coalesce((sc->>'bonus_rush_100')::numeric, 0) else 0 end
    + case when s.rec_yds  >= 100 then coalesce((sc->>'bonus_rec_100')::numeric, 0)  else 0 end
    + s.def_sacks         * coalesce((sc->>'def_sack')::numeric,         1)
    + s.def_int           * coalesce((sc->>'def_int')::numeric,          2)
    + s.def_fum_rec       * coalesce((sc->>'def_fum_rec')::numeric,      2)
    + s.def_safeties      * coalesce((sc->>'def_safety')::numeric,       2)
    + s.def_tds           * coalesce((sc->>'def_td')::numeric,           6)
    + s.st_tds            * coalesce((sc->>'st_td')::numeric,            6)
    + s.def_blocked_kicks * coalesce((sc->>'def_blocked_kick')::numeric, 2)
    + case when s.def_pts_allowed is null then 0
           else tier_points(s.def_pts_allowed, coalesce(sc->'def_pa_tiers', default_pa_tiers())) end
    + case when s.def_yds_allowed is null then 0
           else tier_points(s.def_yds_allowed, coalesce(sc->'def_ya_tiers', '[]'::jsonb)) end
  , 2)
$$;

-- ---------- 3. Injury / status flags on players ----------
-- injury_status is one of: Q (questionable), D (doubtful), O (out), IR, PUP, SUSP. Empty = healthy.
alter table players add column if not exists injury_status text;
alter table players add column if not exists injury_note text;
alter table poll_state add column if not exists last_injuries_at timestamptz;

-- ---------- 4. Lineup view now carries injury + bye flags; IR shows as Bench while IR is off ----------
drop function if exists lineup_view(uuid, int, int);
create function lineup_view(p_team uuid, p_season int, p_week int)
returns table (player_id text, full_name text, "position" text, nfl_team text, slot text, entry_id uuid,
               locked boolean, kickoff_time timestamptz, game_status text, opp text, points numeric,
               injury_status text, injury_note text, on_bye boolean)
language sql stable security definer set search_path = public as $$
  with lg as (select t.league_id as id, l.ir_enabled from teams t join leagues l on l.id = t.league_id where t.id = p_team),
  base as (
    select lu.player_id, lu.slot from lineups lu
     where lu.team_id = p_team and lu.season = p_season and lu.week = p_week
    union all
    select re.player_id, 'BN' from roster_entries re
     where re.team_id = p_team and re.active and p_week >= current_nfl_week(p_season)
       and not exists (select 1 from lineups lu where lu.team_id = p_team and lu.season = p_season
                          and lu.week = p_week and lu.player_id = re.player_id)
  )
  select pl.id, pl.full_name, pl.position, pl.nfl_team,
         case when b.slot = 'IR' and not (select ir_enabled from lg) then 'BN' else b.slot end,
         (select re.id from roster_entries re where re.team_id = p_team and re.player_id = pl.id and re.active),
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
revoke all on function lineup_view(uuid, int, int) from public, anon;
grant execute on function lineup_view(uuid, int, int) to authenticated;

-- ---------- 5. set_lineup: no IR slot while IR is off ----------
create or replace function set_lineup(p_team uuid, p_season int, p_week int, p_assign jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare
  v_league uuid; v_slots jsonb; v_ir boolean; r record; v_n int := 0; v_slot text; v_cnt int; v_pos text; v_old text; v_max int;
begin
  v_league := team_league(p_team);
  if not (owns_team(p_team) or is_commissioner(v_league)) then raise exception 'Not allowed'; end if;
  if p_week < 1 or p_week > 18 then raise exception 'Pick a week from 1 to 18'; end if;
  if p_week < current_nfl_week(p_season) and not is_commissioner(v_league) then
    raise exception 'That week is over, its lineup can''t be changed';
  end if;
  select roster_slots, ir_enabled into v_slots, v_ir from leagues where id = v_league;

  for r in select key as pid, value #>> '{}' as slot from jsonb_each(p_assign) loop
    select pl.position into v_pos from roster_entries re join players pl on pl.id = re.player_id
     where re.team_id = p_team and re.player_id = r.pid and re.active;
    if not found then raise exception 'A player in this lineup is not on your roster'; end if;
    if r.slot not in ('QB','RB','WR','TE','FLEX','K','DEF','BN','IR') then raise exception 'Unknown slot %', r.slot; end if;
    if r.slot = 'IR' and not v_ir then raise exception 'The IR spot is turned off in this league'; end if;
    if r.slot in ('QB','RB','WR','TE','K','DEF') and v_pos <> r.slot then
      raise exception 'A % can''t start in the % slot', v_pos, r.slot;
    end if;
    if r.slot = 'FLEX' and v_pos not in ('RB','WR','TE') then
      raise exception 'Only a RB, WR or TE can start at FLEX';
    end if;
  end loop;

  for v_slot in select unnest(array['QB','RB','WR','TE','FLEX','K','DEF','IR']) loop
    select count(*) into v_cnt from jsonb_each(p_assign) where value #>> '{}' = v_slot;
    v_max := case when v_slot = 'IR' and not v_ir then 0 else coalesce((v_slots ->> v_slot)::int, 0) end;
    if v_cnt > v_max then
      raise exception 'Too many players in % (your league allows %)', v_slot, v_max;
    end if;
  end loop;

  perform ensure_lineup(p_team, p_season, p_week);

  for r in
    select re.player_id as pid, coalesce(p_assign ->> re.player_id, 'BN') as slot
      from roster_entries re where re.team_id = p_team and re.active
  loop
    select slot into v_old from lineups where team_id = p_team and season = p_season and week = p_week and player_id = r.pid;
    if v_old is distinct from r.slot then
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
revoke all on function set_lineup(uuid, int, int, jsonb) from public, anon;
grant execute on function set_lineup(uuid, int, int, jsonb) to authenticated;

-- ---------- 6. Players search: a typed search finds EVERYONE, including players on a roster ----------
drop function if exists player_list(uuid, text, text, text, int, int);
create function player_list(p_league uuid, p_q text default null, p_pos text default null,
                            p_mode text default 'stats', p_limit int default 100, p_offset int default 0)
returns table (id text, full_name text, "position" text, nfl_team text, locked boolean,
               season_points numeric, owner_team_id uuid, injury_status text, injury_note text)
language sql stable security definer set search_path = public as $$
  select x.id, x.full_name, x.position, x.nfl_team, x.locked, x.sp, x.owner, x.injury_status, x.injury_note
    from (
      select p.id, p.full_name, p.position, p.nfl_team, player_locked(p.id, l.current_season) as locked,
             coalesce((select sum(pts.points) from v_player_week_points pts
                        where pts.league_id = p_league and pts.player_id = p.id and pts.season = l.current_season), 0) as sp,
             (select re.team_id from roster_entries re
               where re.league_id = p_league and re.player_id = p.id and re.active limit 1) as owner,
             p.injury_status, p.injury_note
        from players p
        join leagues l on l.id = p_league
       where is_league_member(p_league)
         and p.position in ('QB', 'RB', 'WR', 'TE', 'K', 'DEF')
         and (nullif(btrim(p_q), '') is null or p.full_name ilike '%' || btrim(p_q) || '%')
         and (p_pos is null or p.position = p_pos)
    ) x
   where p_mode = 'all' or x.owner is null or nullif(btrim(p_q), '') is not null
   order by case when p_mode = 'stats' then x.sp end desc nulls last, x.full_name
   limit least(coalesce(p_limit, 100), 300) offset greatest(coalesce(p_offset, 0), 0)
$$;
revoke all on function player_list(uuid, text, text, text, int, int) from public, anon;
grant execute on function player_list(uuid, text, text, text, int, int) to authenticated;

-- ---------- 7. Commissioner: edit who started for any team in any week (past or current) ----------
-- p_assign is {"<player id>": "<slot>"} and REPLACES that team's lineup for the week. Players do not have to be
-- on the roster today (they may have been dropped since), so last week can be put back exactly as it was.
-- Scores and standings are calculated from lineups, so they update by themselves.
create or replace function commissioner_set_week_lineup(p_team uuid, p_season int, p_week int, p_assign jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_league uuid; v_slots jsonb; v_ir boolean; r record; v_pos text; v_slot text; v_cnt int; v_max int;
  v_n int := 0; v_old text; v_name text;
begin
  v_league := team_league(p_team);
  if v_league is null then raise exception 'Team not found'; end if;
  if not is_commissioner(v_league) then raise exception 'Only the commissioner can edit a lineup after the fact'; end if;
  if p_week < 1 or p_week > 18 then raise exception 'Pick a week from 1 to 18'; end if;
  select roster_slots, ir_enabled into v_slots, v_ir from leagues where id = v_league;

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
    if exists (select 1 from lineups lu join teams t on t.id = lu.team_id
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
revoke all on function commissioner_set_week_lineup(uuid, int, int, jsonb) from public, anon;
grant execute on function commissioner_set_week_lineup(uuid, int, int, jsonb) to authenticated;

notify pgrst, 'reload schema';
