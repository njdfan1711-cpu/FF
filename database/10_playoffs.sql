-- =====================================================================
-- 10: Playoffs (two brackets) and the consolation-bracket draft order
-- Run AFTER 04. Safe to run more than once.
--
-- Format (12 teams, bracket games are weeks after the regular season):
--   CHAMPIONSHIP bracket: regular-season finish 1-6. Seeds 1 and 2 get a bye.
--       Round 1: 3 v 6 and 4 v 5. Reseeded each round (best remaining seed plays the worst). Round 3 is the final.
--   CONSOLATION bracket: finish 7-12, same structure (7th and 8th get byes and play the winners of 9 v 12 and 10 v 11).
--       The consolation winner gets the 1st overall pick next year.
--   A tie (or a 0-0 game) goes to the better regular-season seed.
-- =====================================================================
alter table matchups add column if not exists bracket text check (bracket in ('championship', 'consolation'));
alter table matchups add column if not exists round int;

create table if not exists playoff_seeds (
  league_id uuid not null references leagues(id) on delete cascade,
  season    int  not null,
  bracket   text not null check (bracket in ('championship', 'consolation')),
  seed      int  not null,
  team_id   uuid not null references teams(id) on delete cascade,
  reg_rank  int  not null,                -- regular-season finish, 1 = best
  primary key (league_id, season, team_id),
  unique (league_id, season, bracket, seed)
);
alter table playoff_seeds enable row level security;
drop policy if exists playoff_seeds_read on playoff_seeds;
create policy playoff_seeds_read on playoff_seeds for select to authenticated using (is_league_member(league_id));
grant select on playoff_seeds to authenticated;
grant all on playoff_seeds to service_role;

-- results now know which bracket/round a game belongs to, and standings count regular-season games only
create or replace view v_matchup_results with (security_invoker = true) as
select s.matchup_id, s.league_id, s.season, s.week, s.home_team_id, s.away_team_id,
       s.home_points, s.away_points, coalesce(c.complete, false) as complete,
       m.bracket, m.round
  from v_matchup_scores s
  join matchups m on m.id = s.matchup_id
  left join v_week_complete c on c.season = s.season and c.week = s.week;

create or replace view v_standings with (security_invoker = true) as
with sides as (
  select league_id, season, home_team_id as team_id, home_points as pf, away_points as pa
    from v_matchup_results where complete and bracket is null and (home_points <> 0 or away_points <> 0)
  union all
  select league_id, season, away_team_id, away_points, home_points
    from v_matchup_results where complete and bracket is null and (home_points <> 0 or away_points <> 0)
)
select s.league_id, s.season, s.team_id,
       count(*) filter (where s.pf > s.pa)  as wins,
       count(*) filter (where s.pf < s.pa)  as losses,
       count(*) filter (where s.pf = s.pa)  as ties,
       coalesce(sum(s.pf), 0)               as points_for,
       coalesce(sum(s.pa), 0)               as points_against
  from sides s
 group by s.league_id, s.season, s.team_id;

-- rebuilding or clearing the regular schedule also clears the playoff games and seeds

create or replace function generate_schedule(p_league uuid, p_season int, p_weeks int, p_shuffle boolean default true)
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

  delete from playoff_seeds where league_id = p_league and season = p_season;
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

create or replace function clear_schedule(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can clear the schedule'; end if;
  delete from playoff_seeds where league_id = p_league and season = p_season;
  delete from matchups where league_id = p_league and season = p_season;
  perform log_commissioner(p_league, 'schedule_cleared', jsonb_build_object('season', p_season));
end $$;

-- Regular-season finish: win % (ties count half), then points for, then the order teams joined
create or replace function playoff_ranking(p_league uuid, p_season int)
returns table (rank int, team_id uuid)
language sql stable security definer set search_path = public as $$
  select (row_number() over (
            order by (coalesce(s.wins, 0) + 0.5 * coalesce(s.ties, 0))::numeric
                     / greatest(1, coalesce(s.wins, 0) + coalesce(s.losses, 0) + coalesce(s.ties, 0)) desc,
                     coalesce(s.points_for, 0) desc, t.created_at, t.id))::int,
         t.id
    from teams t
    left join v_standings s on s.team_id = t.id and s.league_id = p_league and s.season = p_season
   where t.league_id = p_league
$$;

create or replace function playoff_winner(p_matchup uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select case when s.home_points > s.away_points then s.home_team_id
              when s.away_points > s.home_points then s.away_team_id
              when hs.seed <= aws.seed then s.home_team_id
              else s.away_team_id end
    from v_matchup_scores s
    join matchups m on m.id = s.matchup_id
    join playoff_seeds hs  on hs.league_id = m.league_id  and hs.season = m.season  and hs.team_id = m.home_team_id
    join playoff_seeds aws on aws.league_id = m.league_id and aws.season = m.season and aws.team_id = m.away_team_id
   where s.matchup_id = p_matchup
$$;

create or replace function build_playoffs(p_league uuid, p_season int, p_force boolean default false)
returns int language plpgsql security definer set search_path = public as $$
declare v_reg int; v_n int; b text; r record; v_a uuid; v_b uuid;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can build the playoffs'; end if;
  select regular_season_weeks into v_reg from leagues where id = p_league;
  if (select count(*) from teams where league_id = p_league) <> 12 then
    raise exception 'The playoff format needs exactly 12 teams';
  end if;
  if v_reg + 3 > 18 then raise exception 'The regular season plus 3 playoff weeks has to fit in 18 NFL weeks. Shorten the regular season.'; end if;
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
      values (p_league, p_season, v_reg + 1, v_a, v_b, b, 1);
      v_n := v_n + 1;
    end loop;
  end loop;

  perform log_commissioner(p_league, 'playoffs_built', jsonb_build_object('season', p_season));
  return v_n;
end $$;

-- Creates the next round of each bracket once every game in the current round is final. Safe to call any time.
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
        (p_league, p_season, v_reg + 2, v_surv[1], v_surv[4], b, 2),
        (p_league, p_season, v_reg + 2, v_surv[2], v_surv[3], b, 2);
      v_n := v_n + 2;
    elsif r = 2 and array_length(v_surv, 1) = 2 then
      insert into matchups (league_id, season, week, home_team_id, away_team_id, bracket, round)
      values (p_league, p_season, v_reg + 3, v_surv[1], v_surv[2], b, 3);
      v_n := v_n + 1;
    end if;
  end loop;

  if v_n > 0 then
    perform log_commissioner(p_league, 'playoffs_advanced', jsonb_build_object('season', p_season, 'games', v_n));
  end if;
  return v_n;
end $$;

-- Next year's draft order from the two brackets (needs both finals to be final).
--   Picks 1-6:  consolation bracket, winner first, then the runner-up, semifinal losers, then first-round losers
--   Picks 7-12: championship bracket, first-round losers first ... champion last
--   Teams that went out in the same round: the worse regular-season finish picks first.
create or replace function playoff_draft_order(p_league uuid, p_season int)
returns table (pick int, team_id uuid, bracket text, note text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_league_member(p_league) then raise exception 'Not a member of this league'; end if;
  if (select count(*) from matchups where league_id = p_league and season = p_season and round = 3) < 2
     or exists (
       select 1 from v_matchup_results
        where league_id = p_league and season = p_season and round = 3 and not complete) then
    raise exception 'Both championship games need to be final first';
  end if;

  return query
  with lastg as (
    select ps.team_id, ps.bracket, ps.seed,
           (select m.id from matchups m
             where m.league_id = p_league and m.season = p_season and m.bracket = ps.bracket
               and ps.team_id in (m.home_team_id, m.away_team_id)
             order by m.round desc limit 1) as mid,
           (select m.round from matchups m
             where m.league_id = p_league and m.season = p_season and m.bracket = ps.bracket
               and ps.team_id in (m.home_team_id, m.away_team_id)
             order by m.round desc limit 1) as lr
      from playoff_seeds ps
     where ps.league_id = p_league and ps.season = p_season
  ), el as (
    select l.*, l.lr + (case when playoff_winner(l.mid) = l.team_id then 1 else 0 end) as elim from lastg l
  ), ordered as (
    select e.team_id as tid, e.bracket as br, e.elim,
           row_number() over (
             order by case when e.bracket = 'consolation' then 0 else 1 end,
                      case when e.bracket = 'consolation' then -e.elim else e.elim end,
                      e.seed desc) as rn
      from el e
  )
  select o.rn::int, o.tid, o.br,
         case when o.br = 'consolation' then
                case o.elim when 4 then 'Consolation champion' when 3 then 'Consolation runner-up'
                            when 2 then 'Lost consolation semifinal' else 'Lost consolation round 1' end
              else
                case o.elim when 4 then 'League champion' when 3 then 'Lost the championship game'
                            when 2 then 'Lost championship semifinal' else 'Lost championship round 1' end
         end
    from ordered o order by o.rn;
end $$;

revoke all on function build_playoffs(uuid, int, boolean) from public, anon;
revoke all on function advance_playoffs(uuid, int)        from public, anon;
revoke all on function playoff_draft_order(uuid, int)     from public, anon;
grant execute on function build_playoffs(uuid, int, boolean) to authenticated;
grant execute on function advance_playoffs(uuid, int)        to authenticated;
grant execute on function playoff_draft_order(uuid, int)     to authenticated;

notify pgrst, 'reload schema';
