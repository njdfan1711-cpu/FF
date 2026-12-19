-- =====================================================================
-- 28: IDP (individual defensive players). Run AFTER 27. Safe to run more than once.
--   * Three defensive positions: DL (DE, DT, NT), LB (OLB, ILB, MLB) and DB (CB, S). Lineup slots DL, LB, DB and DFLEX (the IDP flex: any DL, LB or DB).
--   * leagues.idp_enabled turns it on. Off by default, and nothing changes for a league that leaves it off.
--   * Ten new scoring items, all 0 until you set them (the Scoring screen has an "IDP starter values" button):
--     solo tackle, assisted tackle, tackle for loss, sack, QB hit, pass defensed, interception, interception return yard, fumble recovery, defensive touchdown.
--   * Not included: forced fumbles, safeties and blocked kicks by a player. ESPN's box score does not report them per player.
-- Run "Load all NFL players" afterward so the defenders are in your player list.
-- =====================================================================

alter table leagues add column if not exists idp_enabled boolean not null default false;

alter table player_game_stats add column if not exists idp_solo     int     not null default 0;
alter table player_game_stats add column if not exists idp_ast      int     not null default 0;
alter table player_game_stats add column if not exists idp_tfl      numeric not null default 0;
alter table player_game_stats add column if not exists idp_sacks    numeric not null default 0;
alter table player_game_stats add column if not exists idp_qb_hits  int     not null default 0;
alter table player_game_stats add column if not exists idp_pd       int     not null default 0;
alter table player_game_stats add column if not exists idp_int      int     not null default 0;
alter table player_game_stats add column if not exists idp_int_yds  int     not null default 0;
alter table player_game_stats add column if not exists idp_fum_rec  int     not null default 0;
alter table player_game_stats add column if not exists idp_td       int     not null default 0;

alter table lineups drop constraint if exists lineups_slot_check;
alter table lineups add constraint lineups_slot_check
  check (slot in ('QB','RB','WR','TE','FLEX','K','DEF','DL','LB','DB','DFLEX','BN','IR'));

-- may this position be used in this league? (IDP positions only when the league has IDP turned on)
create or replace function pos_ok(p_league uuid, p_pos text) returns boolean
language sql stable security definer set search_path = public as $$
  select p_pos in ('QB','RB','WR','TE','K','DEF')
      or (p_pos in ('DL','LB','DB') and coalesce((select idp_enabled from leagues where id = p_league), false))
$$;

-- turning IDP off while defensive players are on rosters would strand them
create or replace function idp_guard() returns trigger language plpgsql as $$
begin
  if old.idp_enabled and not new.idp_enabled and exists (
       select 1 from roster_entries re join players p on p.id = re.player_id
        where re.league_id = new.id and re.active and p.position in ('DL','LB','DB')) then
    raise exception 'Drop or trade every defensive player (DL, LB, DB) before turning IDP off';
  end if;
  return new;
end $$;
drop trigger if exists idp_guard on leagues;
create trigger idp_guard before update on leagues for each row execute function idp_guard();

-- scoring: the IDP items (all 0 unless the league sets them)
CREATE OR REPLACE FUNCTION public.calc_fantasy_points(s player_game_stats, sc jsonb)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select round(
      s.pass_yds * coalesce((sc->>'pass_yd')::numeric,  0.04)
    + s.pass_td  * coalesce((sc->>'pass_td')::numeric,  4)
    + s.pass_int * coalesce((sc->>'pass_int')::numeric, -2)
    + s.pass_cmp * coalesce((sc->>'pass_cmp')::numeric, 0)
    + greatest(s.pass_att - s.pass_cmp, 0) * coalesce((sc->>'pass_inc')::numeric, 0)
    + s.pass_sacked * coalesce((sc->>'pass_sack')::numeric, 0)
    + s.rush_att * coalesce((sc->>'rush_att')::numeric, 0)
    + s.rush_yds * coalesce((sc->>'rush_yd')::numeric,  0.1)
    + s.rush_td  * coalesce((sc->>'rush_td')::numeric,  6)
    + s.rec      * coalesce((sc->>'rec')::numeric,      1)
    + s.rec_yds  * coalesce((sc->>'rec_yd')::numeric,   0.1)
    + s.rec_td   * coalesce((sc->>'rec_td')::numeric,   6)
    + s.fum_lost * coalesce((sc->>'fum_lost')::numeric, -2)
    + s.kr_yds * coalesce((sc->>'kr_yd')::numeric, 0)
    + s.pr_yds * coalesce((sc->>'pr_yd')::numeric, 0)
    + s.fg_made  * coalesce((sc->>'fg')::numeric,       3)
    + s.fg_yds   * coalesce((sc->>'fg_yd')::numeric,    0)
    + s.fg_40_49   * coalesce((sc->>'fg_bonus_40')::numeric, 0)
    + s.fg_50_plus * coalesce((sc->>'fg_bonus_50')::numeric, 0)
    + (s.fg_att - s.fg_made) * coalesce((sc->>'fg_miss')::numeric, -1)
    + s.xp_made  * coalesce((sc->>'xp')::numeric,       1)
    + greatest(s.xp_att - s.xp_made, 0) * coalesce((sc->>'xp_miss')::numeric, 0)
    + s.two_pt   * coalesce((sc->>'two_pt')::numeric,    0)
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
    + s.idp_solo     * coalesce((sc->>'idp_solo')::numeric,    0)
    + s.idp_ast      * coalesce((sc->>'idp_ast')::numeric,     0)
    + s.idp_tfl      * coalesce((sc->>'idp_tfl')::numeric,     0)
    + s.idp_sacks    * coalesce((sc->>'idp_sack')::numeric,    0)
    + s.idp_qb_hits  * coalesce((sc->>'idp_qb_hit')::numeric,  0)
    + s.idp_pd       * coalesce((sc->>'idp_pd')::numeric,      0)
    + s.idp_int      * coalesce((sc->>'idp_int')::numeric,     0)
    + s.idp_int_yds  * coalesce((sc->>'idp_int_yd')::numeric,  0)
    + s.idp_fum_rec  * coalesce((sc->>'idp_fum_rec')::numeric, 0)
    + s.idp_td       * coalesce((sc->>'idp_td')::numeric,      0)
  , 2)
$function$;

-- ---------- pools, drafts, lineups: allow the IDP positions when the league has IDP on ----------
CREATE OR REPLACE FUNCTION public.available_players(p_league uuid, p_season integer, p_q text DEFAULT NULL::text, p_pos text DEFAULT NULL::text, p_limit integer DEFAULT 60)
 RETURNS TABLE(id text, full_name text, "position" text, nfl_team text, adp numeric)
 LANGUAGE sql
 STABLE
AS $function$
  select p.id, p.full_name, p.position, p.nfl_team, p.adp
    from players p
   where pos_ok(p_league, p.position)
     and (coalesce(p_pos, '') = '' or p.position = p_pos)
     and (coalesce(p_q, '') = '' or p.full_name ilike '%' || p_q || '%')
     and not exists (select 1 from roster_entries re
                      where re.league_id = p_league and re.player_id = p.id and re.active)
     and not exists (select 1 from draft_picks d
                      where d.league_id = p_league and d.season = p_season and d.player_id = p.id)
     and draft_player_allowed(p_league, p_season, p.id)
   order by p.adp nulls last, p.full_name
   limit least(coalesce(p_limit, 60), 200)
$function$;

CREATE OR REPLACE FUNCTION public.draft_do_pick(p_league uuid, p_season integer, p_player text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_cp draft_picks;
begin
  select * into v_cp from draft_picks
   where league_id = p_league and season = p_season and not is_keeper
     and player_id is null and overall is not null
   order by overall limit 1;
  if not found then raise exception 'There are no picks left in this draft'; end if;

  if not exists (select 1 from players where id = p_player and pos_ok(p_league, position)) then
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
end $function$;

CREATE OR REPLACE FUNCTION public.draft_auto_pick(p_league uuid, p_season integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
     where pos_ok(p_league, p.position)
       and draft_player_allowed(p_league, p_season, p.id)
       and not exists (select 1 from roster_entries re where re.league_id = p_league and re.player_id = p.id and re.active)
       and not exists (select 1 from draft_picks d where d.league_id = p_league and d.season = p_season and d.player_id = p.id)
     order by case when p.position in ('K','DEF') and v_cp.round < v_rounds - 1 then 1 else 0 end,
              p.adp nulls last, p.full_name
     limit 1;
  end if;
  if v_pid is null then raise exception 'No players are available to draft'; end if;
  perform draft_do_pick(p_league, p_season, v_pid);
end $function$;

CREATE OR REPLACE FUNCTION public.change_pick(p_league uuid, p_season integer, p_pick uuid, p_player text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_pick draft_picks; v_old text; v_new text; v_team text;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can change a pick'; end if;

  select * into v_pick from draft_picks
   where id = p_pick and league_id = p_league and season = p_season for update;
  if not found then raise exception 'That pick was not found'; end if;
  if v_pick.is_keeper then raise exception 'Keeper picks can''t be changed here. Edit them on the Team rosters screen.'; end if;
  if v_pick.player_id is null then raise exception 'That pick has not been made yet'; end if;
  if v_pick.player_id = p_player then raise exception 'That player is already the pick'; end if;

  if not exists (select 1 from players where id = p_player and pos_ok(p_league, position)) then
    raise exception 'Unknown player';
  end if;
  if exists (select 1 from roster_entries where league_id = p_league and player_id = p_player and active)
     or exists (select 1 from draft_picks where league_id = p_league and season = p_season and player_id = p_player) then
    raise exception 'That player has already been taken';
  end if;

  select full_name into v_old from players where id = v_pick.player_id;
  select full_name into v_new from players where id = p_player;
  select name into v_team from teams where id = v_pick.team_id;

  -- the draft-pick trigger swaps the roster entry (old player off the team, new player on)
  update draft_picks set player_id = p_player where id = v_pick.id;
  delete from draft_queue where league_id = p_league and season = p_season and player_id = p_player;

  perform log_commissioner(p_league, 'draft_pick_edited', jsonb_build_object(
    'round', v_pick.round, 'overall', v_pick.overall, 'team', v_team, 'from', v_old, 'to', v_new));
end $function$;

CREATE OR REPLACE FUNCTION public.free_agent_list(p_league uuid, p_q text DEFAULT NULL::text, p_pos text DEFAULT NULL::text, p_limit integer DEFAULT 50)
 RETURNS TABLE(id text, full_name text, "position" text, nfl_team text, locked boolean, season_points numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p.id, p.full_name, p.position, p.nfl_team, player_locked(p.id, l.current_season),
         coalesce((select sum(pts.points) from v_player_week_points pts
                    where pts.league_id = p_league and pts.player_id = p.id and pts.season = l.current_season), 0)
    from players p
    join leagues l on l.id = p_league
   where is_league_member(p_league)
     and pos_ok(p_league, p.position)
     and not exists (select 1 from roster_entries re where re.league_id = p_league and re.player_id = p.id and re.active)
     and (p_q is null or p.full_name ilike '%' || p_q || '%')
     and (p_pos is null or p.position = p_pos)
   order by 6 desc, p.full_name
   limit least(coalesce(p_limit, 50), 200)
$function$;

CREATE OR REPLACE FUNCTION public.player_list(p_league uuid, p_q text DEFAULT NULL::text, p_pos text DEFAULT NULL::text, p_mode text DEFAULT 'stats'::text, p_limit integer DEFAULT 100, p_offset integer DEFAULT 0)
 RETURNS TABLE(id text, full_name text, "position" text, nfl_team text, locked boolean, season_points numeric, owner_team_id uuid, injury_status text, injury_note text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
         and pos_ok(p_league, p.position)
         and (nullif(btrim(p_q), '') is null or p.full_name ilike '%' || btrim(p_q) || '%')
         and (p_pos is null or p.position = p_pos)
    ) x
   where p_mode = 'all' or x.owner is null or nullif(btrim(p_q), '') is not null
   order by case when p_mode = 'stats' then x.sp end desc nulls last, x.full_name
   limit least(coalesce(p_limit, 100), 300) offset greatest(coalesce(p_offset, 0), 0)
$function$;

CREATE OR REPLACE FUNCTION public.once_player_pool(p_team uuid, p_season integer, p_week integer, p_q text DEFAULT NULL::text, p_slot text DEFAULT NULL::text, p_limit integer DEFAULT 60)
 RETURNS TABLE(id text, full_name text, "position" text, nfl_team text, opp text, kickoff_time timestamp with time zone, locked boolean, no_game boolean, injury_status text, injury_note text, season_points numeric, used_week integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
      join players p on pos_ok(team_league(p_team), p.position) and p.nfl_team is not null
      left join nfl_games g on g.season = p_season and g.season_type = 2 and g.week = p_week
                           and p.nfl_team in (g.home_abbr, g.away_abbr)
     where (p_slot is null or p.position = p_slot or (p_slot = 'FLEX' and p.position in ('RB','WR','TE')))
       and (nullif(btrim(p_q), '') is null or p.full_name ilike '%' || btrim(p_q) || '%')
  )
  select * from x
   order by (used_week is not null or locked or no_game), sp desc, full_name
   limit least(coalesce(p_limit, 60), 300)
$function$;

CREATE OR REPLACE FUNCTION public.import_offline_draft(p_league uuid, p_season integer, p_names text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_status text; i int; v_name text; v_ids text[]; v_applied int := 0; v_err text := null; v_line int := null;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can enter draft picks'; end if;
  if (select draft_mode from leagues where id = p_league) <> 'offline' then
    raise exception 'Turn on Offline draft in Commissioner tools, Draft type first';
  end if;
  if not exists (select 1 from draft_picks where league_id = p_league and season = p_season and overall is not null) then
    raise exception 'Build the draft board first (Commissioner tools, Draft order)';
  end if;
  select status into v_status from draft_state where league_id = p_league and season = p_season;
  if v_status is null or v_status = 'not_started' then
    perform start_draft(p_league, p_season);
  elsif v_status = 'complete' then raise exception 'This draft is already complete';
  elsif v_status = 'paused' then raise exception 'The draft is paused. Resume it first.';
  end if;

  perform set_config('app.skip_draft_log', '1', true);
  for i in 1 .. coalesce(array_length(p_names, 1), 0) loop
    v_name := btrim(coalesce(p_names[i], ''));
    continue when v_name = '';
    select array_agg(id) into v_ids from players
     where lower(full_name) = lower(v_name) and pos_ok(p_league, position);
    if v_ids is null then
      v_err := '"' || v_name || '" was not found. Check the spelling.'; v_line := i; exit;
    elsif array_length(v_ids, 1) > 1 then
      v_err := '"' || v_name || '" matches more than one player. Use the exact name from the Available players list.'; v_line := i; exit;
    end if;
    begin
      perform draft_do_pick(p_league, p_season, v_ids[1]);
      v_applied := v_applied + 1;
    exception when others then
      v_err := '"' || v_name || '": ' || sqlerrm; v_line := i; exit;
    end;
  end loop;
  perform log_commissioner(p_league, 'offline_draft_entered', jsonb_build_object('season', p_season, 'picks', v_applied));
  return jsonb_build_object('applied', v_applied, 'error', v_err, 'line', v_line);
end $function$;

CREATE OR REPLACE FUNCTION public.auction_nominate(p_league uuid, p_season integer, p_player text, p_amount integer DEFAULT NULL::integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

  if not exists (select 1 from players where id = p_player and pos_ok(p_league, position)) then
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
end $function$;

CREATE OR REPLACE FUNCTION public.auction_auto_nominate(p_league uuid, p_season integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare s auction_state; l leagues; v_pid text; v_slots int;
begin
  select * into s from auction_state where league_id = p_league and season = p_season for update;
  if not found or s.nominee_player_id is not null or s.nominating_team_id is null then return; end if;
  select * into l from leagues where id = p_league;
  v_slots := auction_open_slots(p_league, p_season, s.nominating_team_id);
  select p.id into v_pid from players p
   where pos_ok(p_league, p.position)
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
end $function$;

CREATE OR REPLACE FUNCTION public.import_player_ranks(p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r jsonb; v_n int; v_matched int := 0; v_unmatched jsonb := '[]'::jsonb;
begin
  if not exists (select 1 from league_members where user_id = auth.uid() and role = 'commissioner') then
    raise exception 'Only a commissioner can import rankings';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    update players set adp = (r->>'adp')::numeric
     where lower(full_name) = lower(trim(r->>'name'))
       and position in ('QB','RB','WR','TE','K','DEF','DL','LB','DB');
    get diagnostics v_n = row_count;
    if v_n = 0 then v_unmatched := v_unmatched || to_jsonb(r->>'name'); else v_matched := v_matched + 1; end if;
  end loop;
  return jsonb_build_object('matched', v_matched, 'unmatched', v_unmatched);
end $function$;

CREATE OR REPLACE FUNCTION public.set_lineup(p_team uuid, p_season integer, p_week integer, p_assign jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    if r.slot not in ('QB','RB','WR','TE','FLEX','K','DEF','DL','LB','DB','DFLEX','BN','IR') then raise exception 'Unknown slot %', r.slot; end if;
    if r.slot = 'IR' and not v_ir then raise exception 'The IR spot is turned off in this league'; end if;
    if r.slot in ('QB','RB','WR','TE','K','DEF','DL','LB','DB') and v_pos <> r.slot then
      raise exception 'A % can''t start in the % slot', v_pos, r.slot;
    end if;
    if r.slot = 'FLEX' and v_pos not in ('RB','WR','TE') then
      raise exception 'Only a RB, WR or TE can start at FLEX';
    end if;
    if r.slot = 'DFLEX' and v_pos not in ('DL','LB','DB') then
      raise exception 'Only a DL, LB or DB can start at the IDP flex spot';
    end if;
  end loop;

  for v_slot in select unnest(array['QB','RB','WR','TE','FLEX','K','DEF','DL','LB','DB','DFLEX','IR']) loop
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
end $function$;

CREATE OR REPLACE FUNCTION public.commissioner_set_week_lineup(p_team uuid, p_season integer, p_week integer, p_assign jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    if r.slot not in ('QB','RB','WR','TE','FLEX','K','DEF','DL','LB','DB','DFLEX','BN','IR') then raise exception 'Unknown slot %', r.slot; end if;
    if r.slot = 'IR' and not v_ir then raise exception 'The IR spot is turned off in this league'; end if;
    if r.slot in ('QB','RB','WR','TE','K','DEF','DL','LB','DB') and v_pos <> r.slot then
      raise exception '% is a % and can''t start in the % slot', v_name, v_pos, r.slot;
    end if;
    if r.slot = 'FLEX' and v_pos not in ('RB','WR','TE') then
      raise exception '% can''t start at FLEX (only RB, WR or TE)', v_name;
    end if;
    if r.slot = 'DFLEX' and v_pos not in ('DL','LB','DB') then
      raise exception '% can''t start at the IDP flex spot (only DL, LB or DB)', v_name;
    end if;
    if not v_once and exists (select 1 from lineups lu join teams t on t.id = lu.team_id
                where t.league_id = v_league and lu.season = p_season and lu.week = p_week
                  and lu.team_id <> p_team and lu.player_id = r.pid) then
      raise exception '% is already in another team''s lineup that week', v_name;
    end if;
  end loop;

  for v_slot in select unnest(array['QB','RB','WR','TE','FLEX','K','DEF','DL','LB','DB','DFLEX','IR']) loop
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
end $function$;

CREATE OR REPLACE FUNCTION public.enforce_lineup_rules()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_ko timestamptz; v_once boolean; v_pos text; v_name text; v_used int; v_max int; v_cnt int; v_skip boolean;
begin
  v_once := team_is_once(coalesce(new.team_id, old.team_id));
  v_skip := coalesce(current_setting('app.skip_lineup_lock', true), '') = '1';

  -- these apply to everyone, the commissioner included
  if v_once and tg_op in ('INSERT', 'UPDATE') then
    perform pg_advisory_xact_lock(hashtext(new.team_id::text));
    select position, full_name into v_pos, v_name from players where id = new.player_id;
    if new.slot not in ('QB','RB','WR','TE','FLEX','K','DEF','DL','LB','DB','DFLEX') then
      raise exception 'This format has starting slots only (no bench or IR)';
    end if;
    if (new.slot = 'FLEX' and v_pos not in ('RB','WR','TE')) or (new.slot = 'DFLEX' and v_pos not in ('DL','LB','DB')) or (new.slot not in ('FLEX','DFLEX') and v_pos is distinct from new.slot) then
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
end $function$;


grant execute on function pos_ok(uuid, text) to authenticated;
notify pgrst, 'reload schema';
