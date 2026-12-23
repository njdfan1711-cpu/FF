-- =====================================================================
-- 35: Rookie class for mock draft rankings (facts only: pick number, name, position, team).
--   Only the platform owner can load it. Safe to run again. Run after 34.
--   Also: rankings keep using the last full season until the new one has 10 weeks of stats.
-- =====================================================================
create table if not exists mock_rookies (
  season int not null,           -- year of the NFL draft
  pick   int not null check (pick between 1 and 300),
  name   text not null,
  pos    text not null check (pos in ('QB', 'RB', 'WR', 'TE')),
  team   text not null,
  primary key (season, pick)
);
alter table mock_rookies enable row level security;
revoke all on mock_rookies from anon, authenticated;
grant all on mock_rookies to service_role;

-- replaces that year's list; p_rows = [{"pick":1,"name":"...","pos":"QB","team":"KC"}, ...]
create or replace function mock_set_rookies(p_season int, p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  if p_season not between 2020 and 2100 then raise exception 'Enter the draft year'; end if;
  delete from mock_rookies where season = p_season;
  insert into mock_rookies (season, pick, name, pos, team)
  select p_season, r.pick, trim(r.name), r.pos, r.team
    from jsonb_to_recordset(p_rows) as r(pick int, name text, pos text, team text);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function mock_set_rookies(int, jsonb) from public, anon;
grant execute on function mock_set_rookies(int, jsonb) to authenticated;

create or replace function mock_draft_data(p_rec numeric default 1) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_season int; v_next int; sc jsonb;
begin
  select g.season into v_season from nfl_games g join player_game_stats s on s.game_id = g.id
   where g.season_type = 2 group by g.season
   order by (count(distinct g.week) >= 10) desc, g.season desc limit 1;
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
    'rookies', (select coalesce(jsonb_agg(jsonb_build_object('pick', pick, 'name', name, 'pos', pos, 'team', team) order by pick), '[]'::jsonb)
                  from mock_rookies where season = v_next),
    'next_games', (select coalesce(jsonb_agg(jsonb_build_array(week, home_abbr, away_abbr)), '[]'::jsonb)
                     from nfl_games where season = v_next and season_type = 2 and week <= 17));
end $$;
revoke all on function mock_draft_data(numeric) from public, anon;
grant execute on function mock_draft_data(numeric) to authenticated;

notify pgrst, 'reload schema';
