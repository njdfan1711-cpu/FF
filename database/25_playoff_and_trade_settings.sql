-- =====================================================================
-- 25: Customizable playoffs and trade deadline. Run AFTER 24. Safe to run more than once.
--
-- Playoffs (Commissioner tools > Playoffs & trades):
--   * playoff_teams: how many teams make the championship bracket (2 to 8). Default 6.
--   * consolation_enabled: turn the consolation bracket off for a single bracket.
--   * consolation_teams: how many teams are in the consolation bracket (2 to 8). Default 6.
--   Defaults match the old fixed format (6 + 6, top 2 get a bye), so existing leagues behave the same.
--   Teams that miss both brackets simply do not play in the playoffs.
--   Rounds are worked out from the bracket size. The championship is always NFL week 17, so a
--   3-round bracket plays weeks 15, 16, 17 and a 2-round bracket plays weeks 16 and 17.
--   Byes go to the top seeds when a bracket is not a power of 2 (6 teams: seeds 1 and 2 get a bye).
--
-- Trades: trade_expiry_hours is how long a GM has to answer, and how long the commissioner has to approve. Default 48 (2 days).
-- =====================================================================

alter table leagues add column if not exists playoff_teams int not null default 6;
alter table leagues add column if not exists consolation_enabled boolean not null default true;
alter table leagues add column if not exists consolation_teams int not null default 6;
alter table leagues add column if not exists trade_expiry_hours int not null default 48;

alter table leagues drop constraint if exists leagues_playoff_teams_check;
alter table leagues add constraint leagues_playoff_teams_check check (playoff_teams between 2 and 8);
alter table leagues drop constraint if exists leagues_consolation_teams_check;
alter table leagues add constraint leagues_consolation_teams_check check (consolation_teams between 2 and 8);
alter table leagues drop constraint if exists leagues_trade_expiry_hours_check;
alter table leagues add constraint leagues_trade_expiry_hours_check check (trade_expiry_hours between 1 and 720);

-- ---------- bracket math ----------
-- Number of rounds for a bracket of n teams (2: final only, 3 to 4: two rounds, 5 to 8: three rounds)
create or replace function playoff_rounds(n int) returns int language sql immutable as $$
  select case when n < 2 then 0 when n <= 2 then 1 when n <= 4 then 2 when n <= 8 then 3 else 4 end
$$;

-- ---------- build ----------
create or replace function build_playoffs(p_league uuid, p_season int, p_force boolean default false)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_reg int; v_n int; b text; r record; v_a uuid; v_b uuid; v_points boolean; v_guil boolean;
  v_teams int; v_n1 int; v_n2 int; v_size int; v_cnt int; v_byes int; v_rounds int; k int;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can build the playoffs'; end if;
  select regular_season_weeks, once_enabled and not once_head_to_head, guillotine_enabled
    into v_reg, v_points, v_guil from leagues where id = p_league;
  if v_guil then raise exception 'Guillotine leagues have no playoffs'; end if;

  select count(*) into v_teams from teams where league_id = p_league;
  select least(playoff_teams, v_teams),
         case when consolation_enabled then least(consolation_teams, greatest(0, v_teams - least(playoff_teams, v_teams))) else 0 end
    into v_n1, v_n2 from leagues where id = p_league;
  if v_n1 < 2 then raise exception 'The playoffs need at least 2 teams'; end if;
  if v_n2 < 2 then v_n2 := 0; end if;   -- a bracket needs at least 2 teams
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

  -- finishers 1..n1 go to the championship bracket, the next n2 to the consolation bracket, the rest are out
  insert into playoff_seeds (league_id, season, bracket, seed, team_id, reg_rank)
  select p_league, p_season,
         case when rank <= v_n1 then 'championship' else 'consolation' end,
         case when rank <= v_n1 then rank else rank - v_n1 end,
         team_id, rank
    from playoff_ranking(p_league, p_season)
   where rank <= v_n1 + v_n2;

  v_n := 0;
  foreach b in array array['championship', 'consolation'] loop
    select count(*) into v_cnt from playoff_seeds where league_id = p_league and season = p_season and bracket = b;
    if v_cnt < 2 then continue; end if;
    v_rounds := playoff_rounds(v_cnt);
    v_size := 2 ^ v_rounds;
    v_byes := v_size - v_cnt;
    -- round 1: the seeds without a bye, best against worst
    for k in 0 .. ((v_cnt - v_byes) / 2) - 1 loop
      select team_id into v_a from playoff_seeds where league_id = p_league and season = p_season and bracket = b and seed = v_byes + 1 + k;
      select team_id into v_b from playoff_seeds where league_id = p_league and season = p_season and bracket = b and seed = v_cnt - k;
      insert into matchups (league_id, season, week, home_team_id, away_team_id, bracket, round)
      values (p_league, p_season, 17 - v_rounds + 1, v_a, v_b, b, 1);
      v_n := v_n + 1;
    end loop;
  end loop;

  perform log_commissioner(p_league, 'playoffs_built', jsonb_build_object('season', p_season));
  return v_n;
end $$;

-- ---------- advance ----------
create or replace function advance_playoffs(p_league uuid, p_season int) returns int
language plpgsql security definer set search_path = public as $$
declare v_n int := 0; b text; r int; v_surv uuid[]; v_ok boolean; v_cnt int; v_rounds int; v_byes int; k int; v_len int;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can advance the playoffs'; end if;

  foreach b in array array['championship', 'consolation'] loop
    select count(*) into v_cnt from playoff_seeds where league_id = p_league and season = p_season and bracket = b;
    if v_cnt < 2 then continue; end if;
    v_rounds := playoff_rounds(v_cnt);
    v_byes := (2 ^ v_rounds)::int - v_cnt;

    select max(round) into r from matchups
     where league_id = p_league and season = p_season and bracket = b;
    if r is null or r >= v_rounds then continue; end if;

    select bool_and(v.complete) into v_ok
      from matchups m join v_matchup_results v on v.matchup_id = m.id
     where m.league_id = p_league and m.season = p_season and m.bracket = b and m.round = r;
    if not coalesce(v_ok, false) then continue; end if;

    -- survivors: this round's winners, plus the teams that had a bye (they join after round 1)
    select array_agg(x.team_id order by ps.seed) into v_surv
      from (
        select playoff_winner(m.id) as team_id
          from matchups m
         where m.league_id = p_league and m.season = p_season and m.bracket = b and m.round = r
        union
        select ps2.team_id
          from playoff_seeds ps2
         where r = 1 and ps2.league_id = p_league and ps2.season = p_season and ps2.bracket = b and ps2.seed <= v_byes
      ) x
      join playoff_seeds ps on ps.league_id = p_league and ps.season = p_season and ps.team_id = x.team_id;

    v_len := coalesce(array_length(v_surv, 1), 0);
    if v_len >= 2 then       -- re-seed every round: best against worst
      for k in 1 .. v_len / 2 loop
        insert into matchups (league_id, season, week, home_team_id, away_team_id, bracket, round)
        values (p_league, p_season, 17 - v_rounds + r + 1, v_surv[k], v_surv[v_len + 1 - k], b, r + 1);
        v_n := v_n + 1;
      end loop;
    end if;
  end loop;

  if v_n > 0 then
    perform log_commissioner(p_league, 'playoffs_advanced', jsonb_build_object('season', p_season, 'games', v_n));
  end if;
  return v_n;
end $$;

-- ---------- next year's draft order ----------
-- Consolation bracket first (winner picks 1st), then teams that missed both brackets (worse finish first),
-- then the championship bracket (champion picks last). With no consolation bracket the order starts with the teams that missed the playoffs.
create or replace function playoff_draft_order(p_league uuid, p_season int)
returns table (pick int, team_id uuid, bracket text, note text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_league_member(p_league) then raise exception 'Not a member of this league'; end if;
  if not exists (select 1 from playoff_seeds where league_id = p_league and season = p_season) then
    raise exception 'The playoffs have not been built yet';
  end if;
  if exists (
       select 1
         from (select ps.bracket as bk, count(*)::int as cnt
                 from playoff_seeds ps where ps.league_id = p_league and ps.season = p_season
                group by ps.bracket having count(*) >= 2) x
        where not exists (select 1 from matchups m
                           where m.league_id = p_league and m.season = p_season and m.bracket = x.bk and m.round = playoff_rounds(x.cnt))
           or exists (select 1 from v_matchup_results v
                       where v.league_id = p_league and v.season = p_season and v.bracket = x.bk
                         and v.round = playoff_rounds(x.cnt) and not v.complete)
     ) then
    raise exception 'The final games need to be final first';
  end if;

  return query
  with sz as (
    select ps.bracket as bk, playoff_rounds(count(*)::int) as rr
      from playoff_seeds ps where ps.league_id = p_league and ps.season = p_season group by ps.bracket
  ), lastg as (
    select ps.team_id as tid, ps.bracket as bk, ps.seed as sd,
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
    select l.tid, l.bk, l.sd, sz.rr,
           coalesce(l.lr, 0) + (case when l.mid is not null and playoff_winner(l.mid) = l.tid then 1 else 0 end) as elim
      from lastg l join sz on sz.bk = l.bk
  ), allrows as (
    select e.tid, e.bk, e.sd, e.rr, e.elim, 0 as rk from el e
    union all
    select pr.team_id, null::text, 0, 0, 0, pr.rank
      from playoff_ranking(p_league, p_season) pr
     where not exists (select 1 from playoff_seeds s
                        where s.league_id = p_league and s.season = p_season and s.team_id = pr.team_id)
  ), ordered as (
    select a.*, row_number() over (
             order by case when a.bk = 'consolation' then 0 when a.bk is null then 1 else 2 end,
                      case when a.bk = 'consolation' then -a.elim when a.bk is null then -a.rk else a.elim end,
                      a.sd desc) as rn
      from allrows a
  )
  select o.rn::int, o.tid, o.bk,
         case
           when o.bk is null then 'Missed the playoffs'
           when o.bk = 'consolation' then
             case when o.elim = o.rr + 1 then 'Consolation champion'
                  when o.elim = o.rr then 'Consolation runner-up'
                  when o.elim = o.rr - 1 then 'Lost consolation semifinal'
                  else 'Lost consolation round ' || o.elim end
           else
             case when o.elim = o.rr + 1 then 'League champion'
                  when o.elim = o.rr then 'Lost the championship game'
                  when o.elim = o.rr - 1 then 'Lost championship semifinal'
                  else 'Lost championship round ' || o.elim end
         end
    from ordered o order by o.rn;
end $$;

revoke all on function playoff_draft_order(uuid, int) from public, anon;
grant execute on function playoff_draft_order(uuid, int) to authenticated;
revoke all on function build_playoffs(uuid, int, boolean) from public, anon;
revoke all on function advance_playoffs(uuid, int) from public, anon;
grant execute on function build_playoffs(uuid, int, boolean) to authenticated;
grant execute on function advance_playoffs(uuid, int) to authenticated;

-- ---------- trades: the deadline comes from the league ----------
create or replace function trade_window_text(h int) returns text language sql immutable as $$
  select case when h % 24 = 0 then (h / 24)::text || case when h / 24 = 1 then ' day' else ' days' end
              else h::text || case when h = 1 then ' hour' else ' hours' end end
$$;

create or replace function trades_expiry_guard() returns trigger language plpgsql as $$
declare v_h int;
begin
  select trade_expiry_hours into v_h from leagues where id = new.league_id;
  v_h := coalesce(v_h, 48);
  if tg_op = 'INSERT' then
    new.expires_at := coalesce(new.expires_at, now() + make_interval(hours => v_h));
    return new;
  end if;
  if new.status is distinct from old.status then
    if old.status in ('pending_partner', 'pending_commissioner')
       and old.expires_at is not null and old.expires_at <= now()
       and new.status not in ('expired', 'cancelled') then
      raise exception 'This trade expired because it was not answered within %', trade_window_text(v_h);
    end if;
    new.expires_at := case when new.status in ('pending_partner', 'pending_commissioner')
                           then now() + make_interval(hours => v_h) else null end;
  end if;
  return new;
end $$;

create or replace function expire_stale_trades() returns int
language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  with x as (
    update trades t set status = 'expired', updated_at = now(), resolved_at = now(),
           commissioner_note = case when t.status = 'pending_partner'
             then 'Expired automatically: the other GM did not answer within ' || trade_window_text(l.trade_expiry_hours)
             else 'Expired automatically: the commissioner did not act within ' || trade_window_text(l.trade_expiry_hours) end
      from leagues l
     where l.id = t.league_id
       and t.status in ('pending_partner', 'pending_commissioner')
       and t.expires_at is not null and t.expires_at <= now()
    returning 1)
  select count(*) into v_n from x;
  return v_n;
end $$;
revoke all on function expire_stale_trades() from public, anon;
grant execute on function expire_stale_trades() to authenticated, service_role;

notify pgrst, 'reload schema';
