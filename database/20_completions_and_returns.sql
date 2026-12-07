-- =====================================================================
-- 20: Completions / incomplete passes (any player who throws), and kickoff / punt return yards, as scoring items.
-- Run AFTER 19. Safe to run more than once.
-- Nothing changes in your scores until you set a value for them in Commissioner tools, Scoring.
-- Games already loaded don't have these numbers, so pull those weeks again (NFL data, "Re-pull every finished week").
-- =====================================================================
alter table player_game_stats add column if not exists pass_cmp int not null default 0;
alter table player_game_stats add column if not exists pass_att int not null default 0;
alter table player_game_stats add column if not exists kr_yds   int not null default 0;
alter table player_game_stats add column if not exists pr_yds   int not null default 0;

-- Same scoring as file 19, plus:
--   completions x "pass_cmp", incomplete passes (attempts - completions) x "pass_inc"  (whoever threw them, QB or not)
--   kickoff return yards x "kr_yd", punt return yards x "pr_yd"                          (individual players)
create or replace function calc_fantasy_points(s player_game_stats, sc jsonb) returns numeric
language sql immutable as $$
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
  , 2)
$$;

notify pgrst, 'reload schema';
