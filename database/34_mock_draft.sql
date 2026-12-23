-- =====================================================================
-- 34: Solo mock draft (data for our own rankings) + tracking
--   Run BEFORE uploading the new code: the poller starts writing player_game_stats.team.
--   Safe to run again. Run after 33.
-- =====================================================================
alter table player_game_stats add column if not exists team text;  -- the team he played for in THAT game

-- One row per player per regular-season game (weeks 1-17), scored with the default rules and the chosen points per reception.
create or replace function mock_draft_data(p_rec numeric default 1) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_season int; v_next int; sc jsonb;
begin
  select max(g.season) into v_season from nfl_games g join player_game_stats s on s.game_id = g.id where g.season_type = 2;
  if v_season is null then return jsonb_build_object('season', null); end if;
  v_next := v_season + 1;
  sc := default_scoring() || jsonb_build_object('rec', least(greatest(coalesce(p_rec, 1), 0), 1));
  return jsonb_build_object(
    'season', v_season,
    'weeks_loaded', (select count(distinct g.week) from nfl_games g join player_game_stats s on s.game_id = g.id
                      where g.season = v_season and g.season_type = 2 and g.week <= 17),
    -- [player, week, opponent, points, touches (carries + catches), team]
    'games', (select coalesce(jsonb_agg(jsonb_build_array(s.player_id, g.week,
                  case when coalesce(s.team, p.nfl_team) = g.home_abbr then g.away_abbr
                       when coalesce(s.team, p.nfl_team) = g.away_abbr then g.home_abbr end,
                  calc_fantasy_points(s, sc), s.rush_att + s.rec, coalesce(s.team, p.nfl_team))), '[]'::jsonb)
                from player_game_stats s
                join nfl_games g on g.id = s.game_id and g.season = v_season and g.season_type = 2 and g.week <= 17 and g.status = 'post'
                join players p on p.id = s.player_id
               where p.position in ('QB', 'RB', 'WR', 'TE', 'K', 'DEF')),
    'players', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.full_name, 'pos', p.position, 'team', p.nfl_team,
                  'injury', p.injury_status)), '[]'::jsonb)
                  from players p where p.position in ('QB', 'RB', 'WR', 'TE', 'K', 'DEF')
                   and exists (select 1 from player_game_stats s join nfl_games g on g.id = s.game_id
                                where s.player_id = p.id and g.season = v_season and g.season_type = 2)),
    -- next season's schedule, once it has been loaded: [week, home, away]
    'next_games', (select coalesce(jsonb_agg(jsonb_build_array(week, home_abbr, away_abbr)), '[]'::jsonb)
                     from nfl_games where season = v_next and season_type = 2 and week <= 17));
end $$;
revoke all on function mock_draft_data(numeric) from public, anon;
grant execute on function mock_draft_data(numeric) to authenticated;

-- ---------- tracking ----------
alter table growth_events drop constraint if exists growth_events_event_check;
alter table growth_events add constraint growth_events_event_check
  check (event in ('survivor_joined', 'league_cta_click', 'league_created', 'league_joined', 'league_paid', 'mock_draft'));

create or replace function track_mock_draft() returns void language sql security definer set search_path = public as $$
  insert into growth_events (user_id, event)
  select auth.uid(), 'mock_draft'
   where auth.uid() is not null
     and not exists (select 1 from growth_events where user_id = auth.uid() and event = 'mock_draft' and created_at > now() - interval '1 hour')
$$;

-- mock drafters who were not already in a league at their first mock, and how many later paid
create or replace function mock_report() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare result jsonb;
begin
  if auth.uid() is not null and not is_platform_admin() then raise exception 'Not allowed'; end if;
  with m as (select user_id, min(created_at) as first_at from growth_events where event = 'mock_draft' group by user_id),
  u as (
    select m.* from m where not exists (select 1 from growth_events g where g.user_id = m.user_id
        and g.event in ('league_created', 'league_joined') and g.created_at < m.first_at)
  )
  select jsonb_build_object('players', count(*), 'paid', count(*) filter (where exists (
           select 1 from growth_events g where g.user_id = u.user_id and g.event = 'league_paid' and g.created_at >= u.first_at)))
    into result from u;
  return result;
end $$;
revoke all on function track_mock_draft() from public, anon;
revoke all on function mock_report() from public, anon;
grant execute on function track_mock_draft(), mock_report() to authenticated;

notify pgrst, 'reload schema';
