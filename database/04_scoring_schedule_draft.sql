-- =====================================================================
-- 04: Team defense + field-goal distance scoring, schedule, standings, draft room
-- Run AFTER 01 and 03. Safe to run once.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. New settings and columns
-- ---------------------------------------------------------------------
alter table leagues
  add column regular_season_weeks int not null default 14 check (regular_season_weeks between 1 and 18),
  add column draft_pick_seconds   int not null default 90 check (draft_pick_seconds >= 0);   -- 0 = no pick clock

alter table leagues alter column roster_slots set default
  '{"QB":1,"RB":2,"WR":2,"TE":1,"FLEX":1,"K":1,"DEF":1,"BN":6,"IR":1}';

-- team defense can be started in a lineup slot
alter table lineups drop constraint if exists lineups_slot_check;
alter table lineups add constraint lineups_slot_check
  check (slot in ('QB','RB','WR','TE','FLEX','K','DEF','BN','IR'));

alter table players add column adp numeric;     -- average draft position / rank; lower = better. Optional.
create index players_position_idx on players (position);

-- Kicker distance: total yards of made field goals + counts of long ones.
-- Team defense ("DEF-KC" style player rows) uses the def_* / st_* columns.
alter table player_game_stats
  add column fg_yds            int     not null default 0,
  add column fg_40_49          int     not null default 0,
  add column fg_50_plus        int     not null default 0,
  add column def_sacks         numeric not null default 0,   -- numeric: half sacks exist
  add column def_int           int     not null default 0,
  add column def_fum_rec       int     not null default 0,
  add column def_safeties      int     not null default 0,
  add column def_tds           int     not null default 0,   -- interception / fumble return touchdowns
  add column st_tds            int     not null default 0,   -- kick / punt / blocked-kick return touchdowns
  add column def_blocked_kicks int     not null default 0,
  add column def_pts_allowed   int,                           -- null on non-defense rows
  add column def_yds_allowed   int;

-- ---------------------------------------------------------------------
-- 2. Scoring: every value is decimal, so 0.1 per field goal yard makes a 47-yard kick worth 4.7
-- ---------------------------------------------------------------------
create function default_pa_tiers() returns jsonb language sql immutable as $$
  select '[{"max":0,"pts":10},{"max":6,"pts":7},{"max":13,"pts":4},{"max":20,"pts":1},
           {"max":27,"pts":0},{"max":34,"pts":-1},{"max":9999,"pts":-4}]'::jsonb
$$;

-- first tier whose "max" is >= the value wins (tiers are matched in ascending "max" order)
create function tier_points(p_value numeric, p_tiers jsonb) returns numeric
language sql immutable as $$
  select coalesce((
    select (t->>'pts')::numeric
      from jsonb_array_elements(p_tiers) t
     where p_value <= (t->>'max')::numeric
     order by (t->>'max')::numeric
     limit 1), 0)
$$;

create or replace function calc_fantasy_points(s player_game_stats, sc jsonb) returns numeric
language sql immutable as $$
  select round(
      s.pass_yds * coalesce((sc->>'pass_yd')::numeric,  0.04)
    + s.pass_td  * coalesce((sc->>'pass_td')::numeric,  4)
    + s.pass_int * coalesce((sc->>'pass_int')::numeric, -2)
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
    + case when s.pass_yds >= 300 then coalesce((sc->>'bonus_pass_300')::numeric, 0) else 0 end
    + case when s.rush_yds >= 100 then coalesce((sc->>'bonus_rush_100')::numeric, 0) else 0 end
    + case when s.rec_yds  >= 100 then coalesce((sc->>'bonus_rec_100')::numeric, 0)  else 0 end
    -- team defense / special teams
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

-- ---------------------------------------------------------------------
-- 3. Schedule
-- ---------------------------------------------------------------------
-- a team can only play once per week
create function enforce_matchup_once() returns trigger
language plpgsql as $$
begin
  if exists (
    select 1 from matchups m
     where m.league_id = new.league_id and m.season = new.season and m.week = new.week
       and m.id <> new.id
       and (m.home_team_id in (new.home_team_id, new.away_team_id)
         or m.away_team_id in (new.home_team_id, new.away_team_id))
  ) then
    raise exception 'A team can only play once per week';
  end if;
  return new;
end $$;

create trigger matchup_team_once before insert or update on matchups
  for each row execute function enforce_matchup_once();

-- Round-robin ("circle method"). Fewer weeks than a full cycle just uses the first rounds; more weeks
-- repeat the cycle with home/away swapped. An odd number of teams gives one bye per week.
create function generate_schedule(p_league uuid, p_season int, p_weeks int, p_shuffle boolean default true)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_ids uuid[]; v_list uuid[]; v_m int; v_rounds jsonb := '[]'::jsonb; v_pairs jsonb; v_pair jsonb;
  r int; i int; w int; v_cycle int; v_n int := 0; v_home uuid; v_away uuid;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can build the schedule'; end if;
  if p_weeks < 1 or p_weeks > 18 then raise exception 'Choose between 1 and 18 weeks'; end if;

  select array_agg(id order by case when p_shuffle then random() end, created_at)
    into v_ids from teams where league_id = p_league;
  if coalesce(array_length(v_ids, 1), 0) < 2 then raise exception 'You need at least 2 teams to make a schedule'; end if;

  v_list := v_ids;
  if array_length(v_list, 1) % 2 = 1 then v_list := v_list || null::uuid; end if;   -- null = bye
  v_m := array_length(v_list, 1);

  for r in 0 .. v_m - 2 loop
    v_pairs := '[]'::jsonb;
    for i in 1 .. v_m / 2 loop
      if v_list[i] is not null and v_list[v_m + 1 - i] is not null then
        v_pairs := v_pairs || jsonb_build_array(jsonb_build_array(v_list[i], v_list[v_m + 1 - i]));
      end if;
    end loop;
    v_rounds := v_rounds || jsonb_build_array(v_pairs);
    v_list := array[v_list[1], v_list[v_m]] || v_list[2 : v_m - 1];                  -- rotate all but the first
  end loop;

  delete from matchups where league_id = p_league and season = p_season;

  for w in 1 .. p_weeks loop
    v_cycle := (w - 1) / (v_m - 1);
    v_pairs := v_rounds -> ((w - 1) % (v_m - 1));
    for v_pair in select * from jsonb_array_elements(v_pairs) loop
      v_home := (v_pair->>0)::uuid;
      v_away := (v_pair->>1)::uuid;
      if v_cycle % 2 = 1 then
        v_home := (v_pair->>1)::uuid;
        v_away := (v_pair->>0)::uuid;
      end if;
      insert into matchups (league_id, season, week, home_team_id, away_team_id)
      values (p_league, p_season, w, v_home, v_away);
      v_n := v_n + 1;
    end loop;
  end loop;

  perform log_commissioner(p_league, 'schedule_generated', jsonb_build_object('season', p_season, 'weeks', p_weeks));
  return v_n;
end $$;

create function clear_schedule(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can clear the schedule'; end if;
  delete from matchups where league_id = p_league and season = p_season;
  perform log_commissioner(p_league, 'schedule_cleared', jsonb_build_object('season', p_season));
end $$;

-- ---------------------------------------------------------------------
-- 4. Standings: a week counts once every NFL game that week is final
-- ---------------------------------------------------------------------
create view v_week_complete with (security_invoker = true) as
select season, week, bool_and(status = 'post' and stats_final) as complete
  from nfl_games
 where season_type = 2
 group by season, week;

create view v_matchup_results with (security_invoker = true) as
select s.matchup_id, s.league_id, s.season, s.week, s.home_team_id, s.away_team_id,
       s.home_points, s.away_points, coalesce(c.complete, false) as complete
  from v_matchup_scores s
  left join v_week_complete c on c.season = s.season and c.week = s.week;

-- Only teams with at least one finished game appear here; the app fills in zeros for the rest.
-- (A week where nobody set a lineup scores 0-0 and is ignored rather than counted as a tie.)
create view v_standings with (security_invoker = true) as
with sides as (
  select league_id, season, home_team_id as team_id, home_points as pf, away_points as pa
    from v_matchup_results where complete and (home_points <> 0 or away_points <> 0)
  union all
  select league_id, season, away_team_id, away_points, home_points
    from v_matchup_results where complete and (home_points <> 0 or away_points <> 0)
)
select s.league_id, s.season, s.team_id,
       count(*) filter (where s.pf > s.pa)  as wins,
       count(*) filter (where s.pf < s.pa)  as losses,
       count(*) filter (where s.pf = s.pa)  as ties,
       coalesce(sum(s.pf), 0)               as points_for,
       coalesce(sum(s.pa), 0)               as points_against
  from sides s
 group by s.league_id, s.season, s.team_id;

-- ---------------------------------------------------------------------
-- 5. Draft room
-- ---------------------------------------------------------------------
create table draft_state (
  league_id        uuid not null references leagues(id) on delete cascade,
  season           int  not null,
  status           text not null default 'not_started'
                   check (status in ('not_started', 'in_progress', 'paused', 'complete')),
  pick_started_at  timestamptz,      -- when the current pick's clock started
  paused_remaining int,              -- seconds left on the clock when paused
  updated_at       timestamptz not null default now(),
  primary key (league_id, season)
);

create table draft_queue (
  league_id uuid not null references leagues(id) on delete cascade,
  season    int  not null,
  team_id   uuid not null references teams(id) on delete cascade,
  player_id text not null references players(id) on delete cascade,
  position  int  not null,
  primary key (league_id, season, team_id, player_id)
);

alter table draft_state enable row level security;
alter table draft_queue enable row level security;
create policy draft_state_read on draft_state for select to authenticated using (is_league_member(league_id));
create policy queue_read  on draft_queue for select to authenticated using (owns_team(team_id));
create policy queue_write on draft_queue for all    to authenticated
  using (owns_team(team_id)) with check (owns_team(team_id));

alter table draft_picks replica identity full;      -- so Realtime can filter by league_id
alter publication supabase_realtime add table draft_picks, draft_state;

-- (replaces the version from 03) don't log owners' own picks as commissioner actions
create or replace function on_draft_pick() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_pname text; v_tname text;
begin
  if new.is_keeper then return new; end if;

  if tg_op = 'UPDATE' and old.player_id is distinct from new.player_id and old.player_id is not null then
    perform set_config('app.skip_log', '1', true);
    update roster_entries set active = false
     where league_id = old.league_id and player_id = old.player_id and active
       and acquired_via = 'draft' and draft_round = old.round;
  end if;

  if new.player_id is not null and (tg_op = 'INSERT' or old.player_id is distinct from new.player_id) then
    perform set_config('app.skip_log', '1', true);
    insert into roster_entries (league_id, team_id, player_id, acquired_via, draft_round)
    values (new.league_id, new.team_id, new.player_id, 'draft', new.round);

    if auth.uid() is not null and is_commissioner(new.league_id) and not owns_team(new.team_id) then
      select full_name into v_pname from players where id = new.player_id;
      select name into v_tname from teams where id = new.team_id;
      perform log_commissioner(new.league_id, 'draft_pick', jsonb_build_object(
        'round', new.round, 'overall', new.overall, 'player', v_pname, 'team', v_tname));
    end if;
  end if;
  return new;
end $$;

-- Players still on the board (not rostered, not picked), best ADP first then A-Z
create function available_players(p_league uuid, p_season int, p_q text default null,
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
   order by p.adp nulls last, p.full_name
   limit least(coalesce(p_limit, 60), 200)
$$;

-- internal: record the next pick for whoever is on the clock (callers do the authorization)
create function draft_do_pick(p_league uuid, p_season int, p_player text) returns void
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

create function start_draft(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can start the draft'; end if;
  if not exists (select 1 from draft_picks where league_id = p_league and season = p_season and overall is not null) then
    raise exception 'Build the draft board first (Commissioner tools, Draft order)';
  end if;
  if exists (select 1 from draft_state where league_id = p_league and season = p_season and status = 'complete') then
    raise exception 'This draft is already complete';
  end if;
  insert into draft_state (league_id, season, status, pick_started_at)
  values (p_league, p_season, 'in_progress', now())
  on conflict (league_id, season)
  do update set status = 'in_progress', pick_started_at = now(), paused_remaining = null, updated_at = now();
  perform log_commissioner(p_league, 'draft_started', jsonb_build_object('season', p_season));
end $$;

create function pause_draft(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
declare v_secs int;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can pause the draft'; end if;
  select draft_pick_seconds into v_secs from leagues where id = p_league;
  update draft_state
     set status = 'paused', updated_at = now(),
         paused_remaining = greatest(0, v_secs - extract(epoch from now() - pick_started_at)::int)
   where league_id = p_league and season = p_season and status = 'in_progress';
  if not found then raise exception 'The draft is not in progress'; end if;
  perform log_commissioner(p_league, 'draft_paused', jsonb_build_object('season', p_season));
end $$;

create function resume_draft(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
declare v_secs int;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can resume the draft'; end if;
  select draft_pick_seconds into v_secs from leagues where id = p_league;
  update draft_state
     set status = 'in_progress', updated_at = now(),
         pick_started_at = now() - make_interval(secs => greatest(0, v_secs - coalesce(paused_remaining, v_secs))),
         paused_remaining = null
   where league_id = p_league and season = p_season and status = 'paused';
  if not found then raise exception 'The draft is not paused'; end if;
  perform log_commissioner(p_league, 'draft_resumed', jsonb_build_object('season', p_season));
end $$;

-- A team (or the commissioner, for any team) makes the pick that is on the clock
create function make_pick(p_league uuid, p_season int, p_player text) returns void
language plpgsql security definer set search_path = public as $$
declare v_state draft_state; v_cp draft_picks;
begin
  select * into v_state from draft_state
   where league_id = p_league and season = p_season for update;          -- one pick at a time
  if not found or v_state.status <> 'in_progress' then raise exception 'The draft is not in progress'; end if;

  select * into v_cp from draft_picks
   where league_id = p_league and season = p_season and not is_keeper
     and player_id is null and overall is not null
   order by overall limit 1;
  if not found then raise exception 'There are no picks left in this draft'; end if;

  if not (owns_team(v_cp.team_id) or is_commissioner(p_league)) then
    raise exception 'It is not your turn to pick';
  end if;
  perform draft_do_pick(p_league, p_season, p_player);
end $$;

-- Best choice for the team on the clock: first available player in their queue, otherwise best ADP / A-Z.
-- Kickers and defenses are held back until the last two rounds.
create function draft_auto_pick(p_league uuid, p_season int) returns void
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
     and not exists (select 1 from roster_entries re where re.league_id = p_league and re.player_id = q.player_id and re.active)
     and not exists (select 1 from draft_picks d where d.league_id = p_league and d.season = p_season and d.player_id = q.player_id)
   order by q.position limit 1;

  if v_pid is null then
    select p.id into v_pid
      from players p
     where p.position in ('QB','RB','WR','TE','K','DEF')
       and not exists (select 1 from roster_entries re where re.league_id = p_league and re.player_id = p.id and re.active)
       and not exists (select 1 from draft_picks d where d.league_id = p_league and d.season = p_season and d.player_id = p.id)
     order by case when p.position in ('K','DEF') and v_cp.round < v_rounds - 1 then 1 else 0 end,
              p.adp nulls last, p.full_name
     limit 1;
  end if;
  if v_pid is null then raise exception 'No players are available to draft'; end if;
  perform draft_do_pick(p_league, p_season, v_pid);
end $$;

create function auto_pick_now(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can do that'; end if;
  if not exists (select 1 from draft_state where league_id = p_league and season = p_season and status = 'in_progress') then
    raise exception 'The draft is not in progress';
  end if;
  perform draft_auto_pick(p_league, p_season);
end $$;

create function undo_last_pick(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can undo a pick'; end if;
  select id into v_id from draft_picks
   where league_id = p_league and season = p_season and not is_keeper and player_id is not null
   order by overall desc limit 1;
  if v_id is null then raise exception 'There is no pick to undo'; end if;
  update draft_picks set player_id = null where id = v_id;
  update draft_state set status = case when status = 'complete' then 'in_progress' else status end,
         pick_started_at = now(), updated_at = now()
   where league_id = p_league and season = p_season;
  perform log_commissioner(p_league, 'draft_pick_undone', jsonb_build_object('season', p_season));
end $$;

-- Called by pg_cron every few seconds (see 02_cron_and_realtime.sql): auto-pick when a clock runs out
create function run_draft_autopicks() returns int
language plpgsql security definer set search_path = public as $$
declare r record; v_n int := 0;
begin
  for r in
    select ds.league_id, ds.season
      from draft_state ds join leagues l on l.id = ds.league_id
     where ds.status = 'in_progress' and l.draft_pick_seconds > 0
       and ds.pick_started_at + make_interval(secs => l.draft_pick_seconds) < now()
       for update of ds skip locked
  loop
    begin
      perform draft_auto_pick(r.league_id, r.season);
      v_n := v_n + 1;
    exception when others then
      null;     -- never let one league's problem stop the others
    end;
  end loop;
  return v_n;
end $$;

-- Rankings: paste "Player Name, 12.5" lines in the app; matches on exact name (case-insensitive)
create function import_player_ranks(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; v_n int; v_matched int := 0; v_unmatched jsonb := '[]'::jsonb;
begin
  if not exists (select 1 from league_members where user_id = auth.uid() and role = 'commissioner') then
    raise exception 'Only a commissioner can import rankings';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    update players set adp = (r->>'adp')::numeric
     where lower(full_name) = lower(trim(r->>'name'))
       and position in ('QB','RB','WR','TE','K','DEF');
    get diagnostics v_n = row_count;
    if v_n = 0 then v_unmatched := v_unmatched || to_jsonb(r->>'name'); else v_matched := v_matched + 1; end if;
  end loop;
  return jsonb_build_object('matched', v_matched, 'unmatched', v_unmatched);
end $$;

-- grants: callable by signed-in users only; each function checks who is allowed
revoke all on function generate_schedule(uuid, int, int, boolean) from public, anon;
revoke all on function clear_schedule(uuid, int)                  from public, anon;
revoke all on function start_draft(uuid, int)                     from public, anon;
revoke all on function pause_draft(uuid, int)                     from public, anon;
revoke all on function resume_draft(uuid, int)                    from public, anon;
revoke all on function make_pick(uuid, int, text)                 from public, anon;
revoke all on function auto_pick_now(uuid, int)                   from public, anon;
revoke all on function undo_last_pick(uuid, int)                  from public, anon;
revoke all on function import_player_ranks(jsonb)                 from public, anon;
revoke all on function draft_do_pick(uuid, int, text)             from public, anon, authenticated;
revoke all on function draft_auto_pick(uuid, int)                 from public, anon, authenticated;
revoke all on function run_draft_autopicks()                      from public, anon, authenticated;
grant execute on function generate_schedule(uuid, int, int, boolean) to authenticated;
grant execute on function clear_schedule(uuid, int)                  to authenticated;
grant execute on function start_draft(uuid, int)                     to authenticated;
grant execute on function pause_draft(uuid, int)                     to authenticated;
grant execute on function resume_draft(uuid, int)                    to authenticated;
grant execute on function make_pick(uuid, int, text)                 to authenticated;
grant execute on function auto_pick_now(uuid, int)                   to authenticated;
grant execute on function undo_last_pick(uuid, int)                  to authenticated;
grant execute on function import_player_ranks(jsonb)                 to authenticated;
grant execute on function available_players(uuid, int, text, text, int) to authenticated;
