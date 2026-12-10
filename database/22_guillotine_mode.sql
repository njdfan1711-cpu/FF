-- =====================================================================
-- 22: Guillotine mode (optional, off by default).
-- Run AFTER 21. Safe to run more than once.
--
-- In a guillotine league nobody plays a head-to-head game. Every week every surviving team scores its lineup, and when
-- the week's games are final the lowest score is cut. A cut team's players are released to the free-agent pool and that
-- team can no longer set lineups, bid, add players or trade. Play continues until one team is left.
--   * Tie for the cut: the lower season total (all weeks so far) goes. If that is also tied, the commissioner picks.
--   * Final week (Week 17): everyone except the highest scorer is cut, so the league always ends with one team.
--   * The cut runs by itself shortly after the last game of the week goes final (the 10-minute job from file 14),
--     or the commissioner can run it by hand from Commissioner tools, Guillotine.
-- =====================================================================

-- ---------- settings ----------
alter table leagues add column if not exists guillotine_enabled boolean not null default false;
alter table leagues add column if not exists guillotine_first_week int not null default 1 check (guillotine_first_week between 1 and 17);
alter table leagues add column if not exists guillotine_cuts_per_week int not null default 1 check (guillotine_cuts_per_week between 1 and 6);
alter table leagues add column if not exists guillotine_started_week int;   -- the NFL week it was switched on; earlier weeks are never cut

create or replace function guillotine_note_start() returns trigger language plpgsql as $$
begin
  if new.guillotine_enabled and not coalesce(old.guillotine_enabled, false) then
    new.guillotine_started_week := current_nfl_week(new.current_season);
  end if;
  return new;
end $$;
drop trigger if exists guillotine_note_start on leagues;
create trigger guillotine_note_start before update on leagues for each row execute function guillotine_note_start();

-- ---------- who has been cut ----------
create table if not exists guillotine_cuts (
  league_id     uuid not null references leagues(id) on delete cascade,
  season        int  not null,
  week          int  not null,
  team_id       uuid not null references teams(id) on delete cascade,
  points        numeric not null default 0,
  season_points numeric not null default 0,
  created_at    timestamptz not null default now(),
  primary key (league_id, season, team_id)
);
create index if not exists guillotine_cuts_week_idx on guillotine_cuts (league_id, season, week);
alter table guillotine_cuts enable row level security;
drop policy if exists gcuts_read on guillotine_cuts;
create policy gcuts_read on guillotine_cuts for select to authenticated using (is_league_member(league_id));
-- (nobody writes this table directly: only the functions below)

create or replace function team_eliminated(p_team uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from guillotine_cuts c join teams t on t.id = c.team_id join leagues l on l.id = t.league_id
                  where c.team_id = p_team and c.season = l.current_season)
$$;

-- ---------- the weekly ranking ----------
-- Teams still alive at the START of the week, best score first. cut_week is set when that team was cut in this week or later.
create or replace function guillotine_rank(p_league uuid, p_season int, p_week int)
returns table (team_id uuid, team_name text, owner_name text, avatar_url text, points numeric, season_points numeric, cut_week int)
language sql stable security definer set search_path = public as $$
  select t.id, t.name, pr.display_name, pr.avatar_url,
         coalesce((select sum(w.points) from v_team_week_points w where w.team_id = t.id and w.season = p_season and w.week = p_week), 0),
         coalesce((select sum(w.points) from v_team_week_points w where w.team_id = t.id and w.season = p_season and w.week <= p_week), 0),
         c.week
    from teams t
    left join profiles pr on pr.id = t.owner_id
    left join guillotine_cuts c on c.team_id = t.id and c.season = p_season
   where t.league_id = p_league
     and (c.week is null or c.week >= p_week)
   order by 5 desc, 6 desc, t.name
$$;

-- Who would be cut for a week: { n, definite: [ids], tie: [ids], need } (need > 0 means the commissioner must pick `need` of the tied teams)
create or replace function guillotine_pick(p_league uuid, p_season int, p_week int) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_per int; v_alive int; v_n int; i int; v_first int;
  v_ids uuid[]; v_pts numeric[]; v_sp numeric[]; v_def uuid[] := '{}'; v_tie uuid[] := '{}';
begin
  select guillotine_cuts_per_week into v_per from leagues where id = p_league;
  -- worst first: lowest score, then lowest season total
  select array_agg(r.team_id order by r.points, r.season_points, r.team_name),
         array_agg(r.points order by r.points, r.season_points, r.team_name),
         array_agg(r.season_points order by r.points, r.season_points, r.team_name)
    into v_ids, v_pts, v_sp
    from guillotine_rank(p_league, p_season, p_week) r where r.cut_week is null;
  v_alive := coalesce(array_length(v_ids, 1), 0);
  if v_alive <= 1 then
    return jsonb_build_object('n', 0, 'definite', '[]'::jsonb, 'tie', '[]'::jsonb, 'need', 0, 'alive', v_alive);
  end if;
  v_n := case when p_week >= 17 then v_alive - 1 else least(v_per, v_alive - 1) end;

  -- a tie right at the cut line, on both the week's score and the season total, is left for the commissioner
  if v_pts[v_n] = v_pts[v_n + 1] and v_sp[v_n] = v_sp[v_n + 1] then
    v_first := null;
    for i in 1..v_alive loop
      if v_pts[i] = v_pts[v_n] and v_sp[i] = v_sp[v_n] then
        v_tie := v_tie || v_ids[i];
        v_first := coalesce(v_first, i);
      end if;
    end loop;
    v_def := coalesce(v_ids[1:v_first - 1], '{}');
    return jsonb_build_object('n', v_n, 'definite', to_jsonb(v_def), 'tie', to_jsonb(v_tie), 'need', v_n - (v_first - 1), 'alive', v_alive);
  end if;
  return jsonb_build_object('n', v_n, 'definite', to_jsonb(v_ids[1:v_n]), 'tie', '[]'::jsonb, 'need', 0, 'alive', v_alive);
end $$;

-- True when every NFL game that week is over and its stats are locked as final
create or replace function guillotine_week_final(p_season int, p_week int) returns boolean
language sql stable as $$
  select count(*) > 0 and bool_and(g.status = 'post' and coalesce(g.stats_final, false))
    from nfl_games g where g.season = p_season and g.season_type = 2 and g.week = p_week
$$;

-- ---------- doing the cut ----------
create or replace function guillotine_apply(p_league uuid, p_week int, p_pick uuid[], p_force boolean, p_auto boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  l leagues; v_pick jsonb; v_need int; v_tie uuid[]; v_cut uuid[]; v_team uuid; v_row record; v_cuts jsonb := '[]'::jsonb; v_alive int;
begin
  select * into l from leagues where id = p_league;
  if not l.guillotine_enabled then raise exception 'Guillotine mode is not turned on for this league'; end if;
  if p_week < 1 or p_week > 18 then raise exception 'Pick a week from 1 to 18'; end if;
  if p_week < greatest(l.guillotine_first_week, coalesce(l.guillotine_started_week, 1)) then
    raise exception 'Week % is before the first elimination week', p_week;
  end if;
  if exists (select 1 from guillotine_cuts where league_id = p_league and season = l.current_season and week = p_week) then
    raise exception 'Week % has already been cut', p_week;
  end if;
  if exists (select 1 from guillotine_cuts where league_id = p_league and season = l.current_season and week > p_week) then
    raise exception 'A later week has already been cut';
  end if;

  if not coalesce(guillotine_week_final(l.current_season, p_week), false) and not p_force then
    return jsonb_build_object('status', 'waiting');
  end if;

  v_pick := guillotine_pick(p_league, l.current_season, p_week);
  v_alive := (v_pick ->> 'alive')::int;
  if v_alive <= 1 then return jsonb_build_object('status', 'done'); end if;
  v_need := (v_pick ->> 'need')::int;
  v_cut := array(select (x)::uuid from jsonb_array_elements_text(v_pick -> 'definite') x);
  if v_need > 0 then
    v_tie := array(select (x)::uuid from jsonb_array_elements_text(v_pick -> 'tie') x);
    if p_pick is null or coalesce(array_length(p_pick, 1), 0) <> v_need or not (p_pick <@ v_tie) then
      return jsonb_build_object('status', 'tie', 'need', v_need, 'tie', (v_pick -> 'tie'));
    end if;
    v_cut := v_cut || p_pick;
  end if;

  foreach v_team in array v_cut loop
    select * into v_row from guillotine_rank(p_league, l.current_season, p_week) where team_id = v_team;
    insert into guillotine_cuts (league_id, season, week, team_id, points, season_points)
    values (p_league, l.current_season, p_week, v_team, v_row.points, v_row.season_points);

    -- the team's players go back to the free-agent pool; its open bids and trades are cancelled
    update roster_entries set active = false where team_id = v_team and active;
    delete from lineups lu where lu.team_id = v_team
       and coalesce(player_game_kickoff(lu.player_id, lu.season, lu.week), 'infinity') > now();
    update waiver_bids set status = 'cancelled' where team_id = v_team and status = 'pending';
    update trades set status = 'cancelled', commissioner_note = 'Cancelled: a team in this trade was eliminated'
     where league_id = p_league and status in ('pending_partner', 'pending_commissioner')
       and (proposer_team_id = v_team or partner_team_id = v_team);

    insert into commissioner_log (league_id, actor, action, detail)
    values (p_league, case when p_auto then null else auth.uid() end, 'guillotine_cut',
            jsonb_build_object('team', v_row.team_name, 'team_id', v_team, 'week', p_week, 'points', v_row.points,
                               'season_points', v_row.season_points, 'auto', p_auto));
    v_cuts := v_cuts || jsonb_build_object('team_id', v_team, 'team', v_row.team_name, 'points', v_row.points);
  end loop;

  return jsonb_build_object('status', 'cut', 'cut', v_cuts, 'alive', v_alive - array_length(v_cut, 1));
end $$;
revoke all on function guillotine_apply(uuid, int, uuid[], boolean, boolean) from public, anon, authenticated;

-- Commissioner: run (or finish) the cut for a week. p_pick is only needed to break a tie nothing else can settle.
create or replace function guillotine_run_week(p_league uuid, p_week int, p_pick uuid[] default null, p_force boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can run the cut'; end if;
  return guillotine_apply(p_league, p_week, p_pick, p_force, false);
end $$;

-- By itself: the week that just finished, once all its games are final. Ties are left for the commissioner.
create or replace function guillotine_auto_cut(p_league uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l leagues; v_w int;
begin
  select * into l from leagues where id = p_league;
  if not l.guillotine_enabled then return; end if;
  v_w := current_nfl_week(l.current_season) - 1;
  if v_w < greatest(l.guillotine_first_week, coalesce(l.guillotine_started_week, 1)) then return; end if;
  if exists (select 1 from guillotine_cuts where league_id = p_league and season = l.current_season and week >= v_w) then return; end if;
  perform guillotine_apply(p_league, v_w, null, false, true);
exception when others then
  -- never let one league's problem stop the 10-minute job for everyone else
  raise warning 'guillotine_auto_cut failed for %: %', p_league, sqlerrm;
end $$;
revoke all on function guillotine_auto_cut(uuid) from public, anon, authenticated;

-- ---------- what the screens read ----------
create or replace function guillotine_board(p_league uuid, p_season int, p_week int)
returns table (team_id uuid, team_name text, owner_name text, avatar_url text, points numeric, season_points numeric, cut_week int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_league_member(p_league) then return; end if;
  return query select * from guillotine_rank(p_league, p_season, p_week);
end $$;

-- Commissioner view of a week: is it ready, who would go, is there a tie to settle
create or replace function guillotine_preview(p_league uuid, p_week int) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l leagues; v_pick jsonb; v_done boolean; v_tot int; v_fin int;
begin
  if not is_league_member(p_league) then raise exception 'Not allowed'; end if;
  select * into l from leagues where id = p_league;
  v_done := exists (select 1 from guillotine_cuts where league_id = p_league and season = l.current_season and week = p_week);
  select count(*), count(*) filter (where status = 'post' and coalesce(stats_final, false)) into v_tot, v_fin
    from nfl_games where season = l.current_season and season_type = 2 and week = p_week;
  v_pick := guillotine_pick(p_league, l.current_season, p_week);
  return jsonb_build_object(
    'week', p_week, 'processed', v_done, 'games', v_tot, 'games_final', v_fin, 'ready', v_tot > 0 and v_tot = v_fin,
    'eligible', p_week >= greatest(l.guillotine_first_week, coalesce(l.guillotine_started_week, 1)),
    'alive', (v_pick ->> 'alive')::int, 'n', (v_pick ->> 'n')::int, 'need', (v_pick ->> 'need')::int,
    'definite', coalesce((select jsonb_agg(jsonb_build_object('team_id', r.team_id, 'team', r.team_name, 'points', r.points, 'season_points', r.season_points))
                            from guillotine_rank(p_league, l.current_season, p_week) r
                           where r.team_id::text in (select jsonb_array_elements_text(v_pick -> 'definite'))), '[]'::jsonb),
    'tie', coalesce((select jsonb_agg(jsonb_build_object('team_id', r.team_id, 'team', r.team_name, 'points', r.points, 'season_points', r.season_points))
                       from guillotine_rank(p_league, l.current_season, p_week) r
                      where r.team_id::text in (select jsonb_array_elements_text(v_pick -> 'tie'))), '[]'::jsonb));
end $$;

-- One small summary for the nav bar / banners
create or replace function guillotine_status(p_league uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l leagues; v_alive int; v_total int; v_w int; v_prev jsonb; v_win record; v_my int; v_pending text;
begin
  if not is_league_member(p_league) then raise exception 'Not allowed'; end if;
  select * into l from leagues where id = p_league;
  if not l.guillotine_enabled then return jsonb_build_object('enabled', false); end if;
  select count(*) into v_total from teams where league_id = p_league;
  select count(*) into v_alive from teams t where t.league_id = p_league
     and not exists (select 1 from guillotine_cuts c where c.team_id = t.id and c.season = l.current_season);
  v_w := current_nfl_week(l.current_season);
  select c.week into v_my from guillotine_cuts c join teams t on t.id = c.team_id
   where t.league_id = p_league and t.owner_id = auth.uid() and c.season = l.current_season;
  if v_alive > 1 and v_w - 1 >= greatest(l.guillotine_first_week, coalesce(l.guillotine_started_week, 1))
     and not exists (select 1 from guillotine_cuts where league_id = p_league and season = l.current_season and week >= v_w - 1)
     and coalesce(guillotine_week_final(l.current_season, v_w - 1), false) then
    v_prev := guillotine_pick(p_league, l.current_season, v_w - 1);
    v_pending := case when (v_prev ->> 'need')::int > 0 then 'tie' else 'ready' end;
  end if;
  select t.id as team_id, t.name into v_win from teams t where t.league_id = p_league and v_alive = 1
     and exists (select 1 from guillotine_cuts c where c.league_id = p_league and c.season = l.current_season)
     and not exists (select 1 from guillotine_cuts c where c.team_id = t.id and c.season = l.current_season);
  return jsonb_build_object('enabled', true, 'season', l.current_season, 'current_week', v_w, 'alive', v_alive, 'total', v_total,
                            'first_week', l.guillotine_first_week, 'started_week', l.guillotine_started_week, 'cuts_per_week', l.guillotine_cuts_per_week,
                            'my_cut_week', v_my, 'pending', v_pending, 'pending_week', case when v_pending is null then null else v_w - 1 end,
                            'winner', case when v_win.team_id is null then null else jsonb_build_object('team_id', v_win.team_id, 'name', v_win.name) end);
end $$;

revoke all on function guillotine_rank(uuid, int, int), guillotine_pick(uuid, int, int) from public, anon, authenticated;
revoke all on function guillotine_board(uuid, int, int), guillotine_preview(uuid, int), guillotine_status(uuid), guillotine_run_week(uuid, int, uuid[], boolean) from public, anon;
grant execute on function guillotine_board(uuid, int, int), guillotine_preview(uuid, int), guillotine_status(uuid), guillotine_run_week(uuid, int, uuid[], boolean) to authenticated;
grant execute on function team_eliminated(uuid) to authenticated;

-- ---------- a cut team can't come back through the side door ----------
create or replace function guillotine_guard_roster() returns trigger language plpgsql as $$
begin
  if new.active and (tg_op = 'INSERT' or new.team_id is distinct from old.team_id) and team_eliminated(new.team_id) then
    raise exception 'That team has been eliminated from this guillotine league and can''t add players';
  end if;
  return new;
end $$;
drop trigger if exists guillotine_guard_roster on roster_entries;
create trigger guillotine_guard_roster before insert or update of team_id on roster_entries for each row execute function guillotine_guard_roster();

create or replace function guillotine_guard_bid() returns trigger language plpgsql as $$
begin
  if team_eliminated(new.team_id) then raise exception 'That team has been eliminated from this guillotine league and can''t bid'; end if;
  return new;
end $$;
drop trigger if exists guillotine_guard_bid on waiver_bids;
create trigger guillotine_guard_bid before insert on waiver_bids for each row execute function guillotine_guard_bid();

create or replace function guillotine_guard_trade() returns trigger language plpgsql as $$
begin
  if team_eliminated(new.proposer_team_id) or team_eliminated(new.partner_team_id) then
    raise exception 'A team that has been eliminated from this guillotine league can''t trade';
  end if;
  return new;
end $$;
drop trigger if exists guillotine_guard_trade on trades;
create trigger guillotine_guard_trade before insert on trades for each row execute function guillotine_guard_trade();

-- ---------- hook the cut into the 10-minute job (file 14 schedules it; this just adds a step) ----------
create or replace function run_scheduled_waivers() returns int
language plpgsql security definer set search_path = public as $$
declare l record; v_week int; v_n int := 0;
begin
  for l in select id, current_season, waiver_blind_bid, last_rolled_season, last_rolled_week, guillotine_enabled from leagues loop
    if l.guillotine_enabled then perform guillotine_auto_cut(l.id); end if;   -- the week that just ended, once its games are final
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
revoke all on function run_scheduled_waivers() from public, anon, authenticated;

notify pgrst, 'reload schema';
