-- =====================================================================
-- 30: Divisions
--   * Any number of divisions, uneven sizes allowed; the commissioner assigns
--     every team by hand or with a Randomize button.
--   * Schedule: each division opponent can be played 1 or 2 times (default 2);
--     the other weeks are filled with games against the rest of the league.
--   * Standings are grouped by division. Tie-breakers, in order: head-to-head
--     among the tied teams, record against the division, points for.
--   * Optional (off by default): division winners are guaranteed playoff spots
--     and seeded ahead of everyone else.
--   * Guillotine and season-points leagues have no schedule, so they ignore divisions.
-- Safe to run again. Run after 29.
-- =====================================================================

-- ---------- tables and settings ----------
create table if not exists divisions (
  id         uuid primary key default gen_random_uuid(),
  league_id  uuid not null references leagues(id) on delete cascade,
  name       text not null,
  sort_order int  not null default 0,
  created_at timestamptz not null default now(),
  unique (league_id, name)
);
alter table divisions enable row level security;
drop policy if exists divisions_read on divisions;
create policy divisions_read on divisions for select to authenticated using (is_league_member(league_id));
grant select on divisions to authenticated;
grant all on divisions to service_role;

alter table teams   add column if not exists division_id uuid references divisions(id) on delete set null;
alter table leagues add column if not exists divisions_enabled boolean not null default false;
alter table leagues add column if not exists division_games int not null default 2;
alter table leagues add column if not exists division_winners_playoff boolean not null default false;
alter table leagues drop constraint if exists leagues_division_games_check;
alter table leagues add constraint leagues_division_games_check check (division_games in (1, 2));

-- only the commissioner can move a team between divisions (team owners can edit their own team row)
create or replace function teams_division_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.division_id is distinct from old.division_id
     and auth.uid() is not null and not is_commissioner(old.league_id) then
    raise exception 'Only the commissioner can change divisions';
  end if;
  return new;
end $$;
drop trigger if exists teams_division_guard on teams;
create trigger teams_division_guard before update on teams for each row execute function teams_division_guard();

-- ---------- does this league use divisions right now? ----------
-- Divisions only matter when there is a head-to-head schedule.
create or replace function league_uses_divisions(p_league uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select divisions_enabled and not guillotine_enabled and not (once_enabled and not once_head_to_head)
                     from leagues where id = p_league), false)
$$;

-- ---------- commissioner tools ----------
create or replace function division_save(p_league uuid, p_id uuid, p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_name text := btrim(coalesce(p_name, ''));
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can edit divisions'; end if;
  if v_name = '' then raise exception 'Give the division a name'; end if;
  if length(v_name) > 40 then raise exception 'Division names can be up to 40 characters'; end if;
  if exists (select 1 from divisions where league_id = p_league and lower(name) = lower(v_name) and id is distinct from p_id) then
    raise exception 'There is already a division called %', v_name;
  end if;
  if p_id is null then
    insert into divisions (league_id, name, sort_order)
    values (p_league, v_name, coalesce((select max(sort_order) + 1 from divisions where league_id = p_league), 0))
    returning id into v_id;
    perform log_commissioner(p_league, 'division_added', jsonb_build_object('name', v_name));
  else
    update divisions set name = v_name where id = p_id and league_id = p_league returning id into v_id;
    if v_id is null then raise exception 'Division not found'; end if;
    perform log_commissioner(p_league, 'division_renamed', jsonb_build_object('name', v_name));
  end if;
  return v_id;
end $$;

create or replace function division_delete(p_division uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_league uuid; v_name text;
begin
  select league_id, name into v_league, v_name from divisions where id = p_division;
  if v_league is null then raise exception 'Division not found'; end if;
  if not is_commissioner(v_league) then raise exception 'Only the commissioner can edit divisions'; end if;
  delete from divisions where id = p_division;      -- its teams become unassigned
  perform log_commissioner(v_league, 'division_deleted', jsonb_build_object('name', v_name));
end $$;

create or replace function team_set_division(p_team uuid, p_division uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_league uuid;
begin
  select league_id into v_league from teams where id = p_team;
  if v_league is null then raise exception 'Team not found'; end if;
  if not is_commissioner(v_league) then raise exception 'Only the commissioner can assign divisions'; end if;
  if p_division is not null and not exists (select 1 from divisions where id = p_division and league_id = v_league) then
    raise exception 'That division belongs to a different league';
  end if;
  update teams set division_id = p_division where id = p_team;
  perform log_commissioner(v_league, 'division_assigned', jsonb_build_object(
    'team', (select name from teams where id = p_team),
    'division', (select name from divisions where id = p_division)));
end $$;

-- deal the teams out at random, one at a time, so division sizes stay as even as possible
create or replace function divisions_randomize(p_league uuid) returns int
language plpgsql security definer set search_path = public as $$
declare v_divs uuid[]; v_n int; r record; i int := 0;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can assign divisions'; end if;
  select array_agg(id order by sort_order, name) into v_divs from divisions where league_id = p_league;
  v_n := coalesce(array_length(v_divs, 1), 0);
  if v_n < 2 then raise exception 'Add at least 2 divisions first'; end if;
  for r in select id from teams where league_id = p_league order by random() loop
    update teams set division_id = v_divs[(i % v_n) + 1] where id = r.id;
    i := i + 1;
  end loop;
  perform log_commissioner(p_league, 'divisions_randomized', jsonb_build_object('teams', i, 'divisions', v_n));
  return i;
end $$;

-- ---------- tie-breakers ----------
-- Order of finish, regular season only. Ties on win % are broken by: head-to-head record among the
-- teams tied (no games between them counts as even), record against the division, points for, join order.
-- p_by_division = true ranks each division on its own (1 = division winner); false ranks the whole league.
create or replace function tiebreak_order(p_league uuid, p_season int, p_by_division boolean)
returns table (team_id uuid, rnk int)
language sql stable security definer set search_path = public as $$
  with g as (
    select home_team_id as t, away_team_id as o, home_points as pf, away_points as pa
      from v_matchup_results
     where league_id = p_league and season = p_season and bracket is null and complete and (home_points <> 0 or away_points <> 0)
    union all
    select away_team_id, home_team_id, away_points, home_points
      from v_matchup_results
     where league_id = p_league and season = p_season and bracket is null and complete and (home_points <> 0 or away_points <> 0)
  ), tm as (
    select id, division_id, created_at from teams where league_id = p_league
  ), rec as (
    select tm.id as tid, tm.division_id as div, tm.created_at as joined,
           coalesce(sum(case when g.pf > g.pa then 1 when g.pf = g.pa then 0.5 else 0 end), 0) as pts,
           count(g.t) as gp,
           coalesce(sum(g.pf), 0) as pf
      from tm left join g on g.t = tm.id
     group by tm.id, tm.division_id, tm.created_at
  ), pct as (
    select rec.*, case when gp = 0 then 0 else pts / gp end as p from rec
  ), h2h as (
    select a.tid,
           coalesce(sum(case when g.pf > g.pa then 1 when g.pf = g.pa then 0.5 else 0 end), 0) as hw,
           count(g.t) as hg
      from pct a
      left join pct b on b.p = a.p and b.tid <> a.tid
                     and (not p_by_division or b.div is not distinct from a.div)
      left join g on g.t = a.tid and g.o = b.tid
     group by a.tid
  ), dv as (
    select a.tid,
           coalesce(sum(case when g.pf > g.pa then 1 when g.pf = g.pa then 0.5 else 0 end), 0) as dw,
           count(g.t) as dg
      from pct a
      left join tm ot on ot.id <> a.tid and ot.division_id is not null and ot.division_id = a.div
      left join g on g.t = a.tid and g.o = ot.id
     group by a.tid
  )
  select pct.tid,
         (row_number() over (
            partition by case when p_by_division then pct.div end
            order by pct.p desc,
                     case when h2h.hg = 0 then 0.5 else h2h.hw / h2h.hg end desc,
                     case when dv.dg = 0 then 0.5 else dv.dw / dv.dg end desc,
                     pct.pf desc, pct.joined, pct.tid))::int
    from pct join h2h on h2h.tid = pct.tid join dv on dv.tid = pct.tid
$$;

-- what the Standings screen shows: overall finish, finish inside the division, and the playoff seed
create or replace function division_standings(p_league uuid, p_season int)
returns table (team_id uuid, division_id uuid, division_rank int, overall_rank int, seed int)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not is_league_member(p_league) then raise exception 'Not a member of this league'; end if;
  return query
    select t.id, t.division_id, d.rnk, o.rnk, s.rank
      from teams t
      join tiebreak_order(p_league, p_season, false) o on o.team_id = t.id
      join tiebreak_order(p_league, p_season, true)  d on d.team_id = t.id
      join playoff_ranking(p_league, p_season)       s on s.team_id = t.id
     where t.league_id = p_league;
end $$;

-- ---------- playoff seeding ----------
-- Without divisions: exactly as before (win %, points for; points-only leagues use total points).
-- With divisions: the tie-breakers above, and, if the commissioner turned it on, division winners
-- take the top seeds (best record among them first) before everyone else.
create or replace function playoff_ranking(p_league uuid, p_season int)
returns table (rank int, team_id uuid)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if league_uses_divisions(p_league) then
    return query
      with o as (select * from tiebreak_order(p_league, p_season, false)),
           d as (select * from tiebreak_order(p_league, p_season, true)),
           win as (select coalesce(division_winners_playoff, false) as on_ from leagues where id = p_league)
      select (row_number() over (
                order by case when win.on_ and t.division_id is not null and d.rnk = 1 then 0 else 1 end, o.rnk))::int,
             o.team_id
        from o
        join d on d.team_id = o.team_id
        join teams t on t.id = o.team_id
        cross join win;
  else
    return query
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
       where t.league_id = p_league;
  end if;
end $$;

-- ---------- schedule ----------
-- Round-robin rounds (circle method) for a list of teams. Each round is a list of [home, away] pairs.
-- An odd number of teams means one team sits out each round.
create or replace function circle_rounds(p_ids uuid[]) returns jsonb
language plpgsql immutable as $$
declare v_list uuid[] := p_ids; v_m int; v_rounds jsonb := '[]'::jsonb; v_pairs jsonb; r int; i int;
begin
  if coalesce(array_length(v_list, 1), 0) < 2 then return '[]'::jsonb; end if;
  if array_length(v_list, 1) % 2 = 1 then v_list := v_list || null::uuid; end if;
  v_m := array_length(v_list, 1);
  for r in 0 .. v_m - 2 loop
    v_pairs := '[]'::jsonb;
    for i in 1 .. v_m / 2 loop
      if v_list[i] is not null and v_list[v_m + 1 - i] is not null then
        v_pairs := v_pairs || jsonb_build_array(jsonb_build_array(v_list[i], v_list[v_m + 1 - i]));
      end if;
    end loop;
    v_rounds := v_rounds || jsonb_build_array(v_pairs);
    v_list := array[v_list[1], v_list[v_m]] || v_list[2 : v_m - 1];
  end loop;
  return v_rounds;
end $$;

-- With divisions on: first every team plays everyone once, then (if division games = 2) a block of
-- division-only rounds so division opponents meet twice. Teams with no division game in a block round
-- are paired with other idle teams. When there are fewer weeks than that, the rounds with the most
-- division games come first. Without divisions this builds exactly the same schedule as before.
create or replace function generate_schedule(p_league uuid, p_season int, p_weeks int, p_shuffle boolean default true)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_ids uuid[]; v_seq jsonb; v_blk jsonb := '[]'::jsonb; v_sets jsonb := '[]'::jsonb; v_pairs jsonb; v_pair jsonb;
  v_div boolean; v_dg int; v_divs uuid[]; d uuid; v_dteams uuid[]; v_len int; v_longest int := 0;
  v_used uuid[]; v_idle uuid[]; v_cnt jsonb := '{}'::jsonb; v_key text; v_c int; v_best uuid; v_bestc int; j int;
  k int; w int; v_cycle int; v_n int := 0; v_home uuid; v_away uuid; v_a uuid;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can build the schedule'; end if;
  if p_weeks < 1 or p_weeks > 18 then raise exception 'Choose between 1 and 18 weeks'; end if;

  select array_agg(id order by case when p_shuffle then random() end, created_at)
    into v_ids from teams where league_id = p_league;
  if coalesce(array_length(v_ids, 1), 0) < 2 then raise exception 'You need at least 2 teams to make a schedule'; end if;

  v_div := league_uses_divisions(p_league);
  if v_div then
    if exists (select 1 from teams where league_id = p_league and division_id is null) then
      raise exception 'Assign every team to a division first (Commissioner tools, Divisions), or turn divisions off';
    end if;
    select array_agg(x.id order by x.sort_order, x.name) into v_divs
      from divisions x where x.league_id = p_league and exists (select 1 from teams t where t.division_id = x.id);
    if coalesce(array_length(v_divs, 1), 0) < 2 then
      raise exception 'Divisions need at least 2 divisions that have teams in them';
    end if;
    select division_games into v_dg from leagues where id = p_league;
  end if;

  v_seq := circle_rounds(v_ids);                      -- everyone plays everyone once
  v_len := jsonb_array_length(v_seq);

  if v_div then
    -- pair meeting counts so far (used only to fill idle teams sensibly)
    for k in 0 .. v_len - 1 loop
      for v_pair in select * from jsonb_array_elements(v_seq -> k) loop
        v_key := least(v_pair->>0, v_pair->>1) || '|' || greatest(v_pair->>0, v_pair->>1);
        v_cnt := jsonb_set(v_cnt, array[v_key], to_jsonb(coalesce((v_cnt->>v_key)::int, 0) + 1));
      end loop;
    end loop;

    -- fewer weeks than opponents: the rounds with the most division games come first
    if p_weeks < v_len then
      select jsonb_agg(r.elem order by r.sc desc, r.ord) into v_seq from (
        select e.value as elem, e.ordinality as ord,
               (select count(*) from jsonb_array_elements(e.value) p
                 where (select division_id from teams where id = (p->>0)::uuid)
                     = (select division_id from teams where id = (p->>1)::uuid)) as sc
          from jsonb_array_elements(v_seq) with ordinality e
      ) r;
    end if;

    -- division rematch block: every division plays its own round robin at the same time
    if v_dg = 2 then
      foreach d in array v_divs loop
        v_dteams := array(select u.x from unnest(v_ids) with ordinality u(x, o)
                           join teams t on t.id = u.x where t.division_id = d order by u.o);
        v_sets := v_sets || jsonb_build_array(circle_rounds(v_dteams));
        v_longest := greatest(v_longest, jsonb_array_length(circle_rounds(v_dteams)));
      end loop;
      for k in 0 .. v_longest - 1 loop
        v_pairs := '[]'::jsonb;
        for v_pair in select * from jsonb_array_elements(v_sets) loop
          if k < jsonb_array_length(v_pair) then v_pairs := v_pairs || (v_pair -> k); end if;
        end loop;
        -- teams with no division game this round play each other instead (fewest meetings first)
        v_used := coalesce(array(select x::uuid from jsonb_array_elements(v_pairs) p, jsonb_array_elements_text(p) x), '{}');
        v_idle := array(select u.x from unnest(v_ids) u(x) where not (u.x = any (v_used)));
        while coalesce(array_length(v_idle, 1), 0) >= 2 loop
          v_a := v_idle[1]; v_best := null; v_bestc := 1000000;
          for j in 2 .. array_length(v_idle, 1) loop
            v_key := least(v_a::text, v_idle[j]::text) || '|' || greatest(v_a::text, v_idle[j]::text);
            v_c := coalesce((v_cnt->>v_key)::int, 0);
            if v_c < v_bestc then v_bestc := v_c; v_best := v_idle[j]; end if;
          end loop;
          v_pairs := v_pairs || jsonb_build_array(jsonb_build_array(v_a, v_best));
          v_key := least(v_a::text, v_best::text) || '|' || greatest(v_a::text, v_best::text);
          v_cnt := jsonb_set(v_cnt, array[v_key], to_jsonb(coalesce((v_cnt->>v_key)::int, 0) + 1));
          v_idle := array_remove(array_remove(v_idle, v_a), v_best);
        end loop;
        v_blk := v_blk || jsonb_build_array(v_pairs);
      end loop;
      v_seq := v_seq || v_blk;
      v_len := jsonb_array_length(v_seq);
    end if;
  end if;

  delete from playoff_seeds where league_id = p_league and season = p_season;
  delete from matchups where league_id = p_league and season = p_season;

  for w in 1 .. p_weeks loop
    v_cycle := (w - 1) / v_len;
    v_pairs := v_seq -> ((w - 1) % v_len);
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

  perform log_commissioner(p_league, 'schedule_generated',
    jsonb_build_object('season', p_season, 'weeks', p_weeks, 'divisions', v_div));
  return v_n;
end $$;

-- ---------- access ----------
revoke all on function league_uses_divisions(uuid)                from public, anon;
revoke all on function division_save(uuid, uuid, text)            from public, anon;
revoke all on function division_delete(uuid)                      from public, anon;
revoke all on function team_set_division(uuid, uuid)              from public, anon;
revoke all on function divisions_randomize(uuid)                  from public, anon;
revoke all on function tiebreak_order(uuid, int, boolean)         from public, anon;
revoke all on function division_standings(uuid, int)              from public, anon;
revoke all on function playoff_ranking(uuid, int)                 from public, anon;
revoke all on function circle_rounds(uuid[])                      from public, anon;
revoke all on function generate_schedule(uuid, int, int, boolean) from public, anon;
grant execute on function league_uses_divisions(uuid)                to authenticated;
grant execute on function division_save(uuid, uuid, text)            to authenticated;
grant execute on function division_delete(uuid)                      to authenticated;
grant execute on function team_set_division(uuid, uuid)              to authenticated;
grant execute on function divisions_randomize(uuid)                  to authenticated;
grant execute on function tiebreak_order(uuid, int, boolean)         to authenticated;
grant execute on function division_standings(uuid, int)              to authenticated;
grant execute on function playoff_ranking(uuid, int)                 to authenticated;
grant execute on function circle_rounds(uuid[])                      to authenticated;
grant execute on function generate_schedule(uuid, int, int, boolean) to authenticated;

notify pgrst, 'reload schema';
