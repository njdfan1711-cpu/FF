-- =====================================================================
-- Fantasy Football (private hobby league) — Supabase schema
-- Run this ONCE in a FRESH Supabase project (SQL Editor -> New query).
-- Deliberately uses plain "create table" (no "if not exists") so that any
-- collision with an existing table fails loudly instead of silently skipping.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Profiles (one per auth user)
-- ---------------------------------------------------------------------
create table profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  display_name text not null,
  created_at   timestamptz not null default now()
);

create function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, display_name)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data->>'display_name', ''), split_part(new.email, '@', 1))
  );
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- ---------------------------------------------------------------------
-- 2. Leagues, members, teams
-- ---------------------------------------------------------------------
create table leagues (
  id               uuid primary key default gen_random_uuid(),
  name             text not null,
  current_season   int  not null,
  invite_code      text not null unique default substr(replace(gen_random_uuid()::text, '-', ''), 1, 8),
  num_teams        int  not null default 10 check (num_teams between 2 and 20),
  draft_rounds     int  not null default 15 check (draft_rounds >= 1),

  -- lineup slots (informational for the UI in v1)
  roster_slots     jsonb not null default '{"QB":1,"RB":2,"WR":2,"TE":1,"FLEX":1,"K":1,"BN":6,"IR":1}',

  -- scoring: every key optional, calc_fantasy_points() falls back to these defaults (PPR)
  scoring_settings jsonb not null default '{
    "pass_yd":0.04,"pass_td":4,"pass_int":-2,
    "rush_yd":0.1,"rush_td":6,
    "rec":1,"rec_yd":0.1,"rec_td":6,
    "fum_lost":-2,"fg":3,"fg_miss":-1,"xp":1,
    "bonus_pass_300":0,"bonus_rush_100":0,"bonus_rec_100":0
  }',

  -- keeper settings
  keepers_enabled          boolean not null default true,
  max_keepers              int     not null default 3 check (max_keepers >= 0),
  max_keeper_years         int     check (max_keeper_years is null or max_keeper_years >= 1), -- null = unlimited
  keeper_round_escalation  int     not null default 1 check (keeper_round_escalation >= 0),   -- rounds earlier per keep
  undrafted_base_round     int     not null default 10 check (undrafted_base_round >= 1),     -- cost basis for waiver/FA pickups
  allow_same_round_keepers boolean not null default false,
  keeper_deadline          timestamptz,

  created_by uuid not null references profiles(id),
  created_at timestamptz not null default now()
);

create table league_members (
  league_id uuid not null references leagues(id) on delete cascade,
  user_id   uuid not null references profiles(id) on delete cascade,
  role      text not null default 'member' check (role in ('commissioner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (league_id, user_id)
);

create table teams (
  id        uuid primary key default gen_random_uuid(),
  league_id uuid not null references leagues(id) on delete cascade,
  owner_id  uuid not null references profiles(id) on delete cascade,
  name      text not null,
  created_at timestamptz not null default now(),
  unique (league_id, owner_id)
);

-- RLS helper functions (security definer so policies don't recurse)
create function is_league_member(p_league uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from league_members where league_id = p_league and user_id = auth.uid());
$$;

create function is_commissioner(p_league uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from league_members
                 where league_id = p_league and user_id = auth.uid() and role = 'commissioner');
$$;

create function team_league(p_team uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select league_id from teams where id = p_team;
$$;

create function owns_team(p_team uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from teams where id = p_team and owner_id = auth.uid());
$$;

-- ---------------------------------------------------------------------
-- 3. NFL data (written ONLY by the polling Edge Function / service role)
-- ---------------------------------------------------------------------
create table players (
  id         text primary key,          -- provider (ESPN) athlete id
  full_name  text not null,
  position   text,
  nfl_team   text,                      -- team abbreviation, e.g. KC
  status     text,
  updated_at timestamptz not null default now()
);

create table nfl_games (
  id            text primary key,       -- provider event id
  season        int  not null,
  season_type   int  not null default 2,  -- 2 = regular season, 3 = postseason
  week          int  not null,
  kickoff_time  timestamptz not null,
  status        text not null check (status in ('pre', 'in', 'post')),
  status_detail text,
  period        int,
  clock         text,
  home_abbr     text not null,
  away_abbr     text not null,
  home_score    int  not null default 0,
  away_score    int  not null default 0,
  stats_final   boolean not null default false,  -- true once final box score has been pulled
  updated_at    timestamptz not null default now()
);
create index nfl_games_week_idx on nfl_games (season, season_type, week);

create table player_game_stats (
  game_id   text not null references nfl_games(id) on delete cascade,
  player_id text not null references players(id),
  pass_yds  int not null default 0,
  pass_td   int not null default 0,
  pass_int  int not null default 0,
  rush_yds  int not null default 0,
  rush_td   int not null default 0,
  rec       int not null default 0,
  rec_yds   int not null default 0,
  rec_td    int not null default 0,
  fum_lost  int not null default 0,
  fg_made   int not null default 0,
  fg_att    int not null default 0,
  xp_made   int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (game_id, player_id)
);
create index player_game_stats_player_idx on player_game_stats (player_id);

-- single-row table the poller uses to throttle itself on non-game days
create table poll_state (
  id                 int primary key default 1 check (id = 1),
  last_scoreboard_at timestamptz
);
insert into poll_state default values;

-- ---------------------------------------------------------------------
-- 4. Rosters, draft, keepers
-- ---------------------------------------------------------------------
create table roster_entries (
  id           uuid primary key default gen_random_uuid(),
  league_id    uuid not null references leagues(id) on delete cascade,
  team_id      uuid not null references teams(id) on delete cascade,
  player_id    text not null references players(id),
  acquired_via text not null check (acquired_via in ('draft', 'waiver', 'free_agent', 'trade')),
  draft_round  int,                         -- round originally drafted in; null if never drafted
  years_kept   int not null default 0,      -- how many times this player has been kept so far
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);
-- a player can be actively rostered by only one team per league
create unique index roster_entries_one_active on roster_entries (league_id, player_id) where active;
create index roster_entries_team_idx on roster_entries (team_id) where active;

create table draft_picks (
  id            uuid primary key default gen_random_uuid(),
  league_id     uuid not null references leagues(id) on delete cascade,
  season        int  not null,
  round         int  not null check (round >= 1),
  pick_in_round int,
  overall       int,
  team_id       uuid not null references teams(id),
  player_id     text references players(id),
  is_keeper     boolean not null default false,
  created_at    timestamptz not null default now()
);
create index draft_picks_league_idx on draft_picks (league_id, season);

-- Making a (non-keeper) draft pick puts the player on that team's roster
create function on_draft_pick() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.player_id is not null and not new.is_keeper then
    insert into roster_entries (league_id, team_id, player_id, acquired_via, draft_round)
    values (new.league_id, new.team_id, new.player_id, 'draft', new.round);
  end if;
  return new;
end $$;

create trigger draft_pick_adds_roster_entry
  after insert on draft_picks
  for each row execute function on_draft_pick();

-- season = the season the player is being kept INTO (offseason N -> season N+1)
create table keeper_selections (
  id              uuid primary key default gen_random_uuid(),
  league_id       uuid not null references leagues(id) on delete cascade,
  season          int  not null,
  team_id         uuid not null references teams(id) on delete cascade,
  roster_entry_id uuid not null references roster_entries(id) on delete cascade,
  player_id       text not null references players(id),   -- filled in by trigger
  keeper_round    int  not null,                           -- filled in by trigger (the cost)
  created_at      timestamptz not null default now(),
  unique (league_id, season, roster_entry_id)
);

-- What each rostered player would cost as a keeper, and whether they're eligible
create view v_keeper_candidates with (security_invoker = true) as
select
  re.id as roster_entry_id, re.league_id, re.team_id, re.player_id,
  p.full_name, p.position, p.nfl_team,
  re.draft_round, re.years_kept,
  coalesce(re.draft_round, l.undrafted_base_round)
    - l.keeper_round_escalation * (re.years_kept + 1) as cost_round,
  case
    when not l.keepers_enabled then 'Keepers are disabled in this league'
    when l.max_keeper_years is not null and re.years_kept >= l.max_keeper_years
      then 'Reached the maximum number of keeper years'
    when coalesce(re.draft_round, l.undrafted_base_round)
         - l.keeper_round_escalation * (re.years_kept + 1) < 1
      then 'Keeper cost would be earlier than round 1'
    else null
  end as ineligible_reason
from roster_entries re
join leagues l on l.id = re.league_id
join players p on p.id = re.player_id
where re.active;

-- Validates every keeper selection; sets the cost round itself so it can't be spoofed
create function enforce_keeper_rules() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_re   roster_entries;
  v_l    leagues;
  v_cost int;
  v_cnt  int;
begin
  select * into v_re from roster_entries where id = new.roster_entry_id;
  if not found or not v_re.active then
    raise exception 'That player is not on an active roster';
  end if;
  if v_re.team_id <> new.team_id or v_re.league_id <> new.league_id then
    raise exception 'That player is not on this team';
  end if;

  select * into v_l from leagues where id = new.league_id;
  if not v_l.keepers_enabled then
    raise exception 'Keepers are disabled in this league';
  end if;

  if v_l.keeper_deadline is not null and now() > v_l.keeper_deadline
     and auth.uid() is not null and not is_commissioner(v_l.id) then
    raise exception 'The keeper deadline has passed';
  end if;

  if v_l.max_keeper_years is not null and v_re.years_kept >= v_l.max_keeper_years then
    raise exception 'This player has reached the maximum number of keeper years';
  end if;

  v_cost := coalesce(v_re.draft_round, v_l.undrafted_base_round)
            - v_l.keeper_round_escalation * (v_re.years_kept + 1);
  if v_cost < 1 then
    raise exception 'Keeper cost would be earlier than round 1';
  end if;

  select count(*) into v_cnt from keeper_selections
   where league_id = new.league_id and season = new.season and team_id = new.team_id
     and id <> new.id;
  if v_cnt >= v_l.max_keepers then
    raise exception 'Keeper limit reached (% per team)', v_l.max_keepers;
  end if;

  if not v_l.allow_same_round_keepers and exists (
    select 1 from keeper_selections
     where league_id = new.league_id and season = new.season and team_id = new.team_id
       and keeper_round = v_cost and id <> new.id
  ) then
    raise exception 'You already have a keeper costing round %', v_cost;
  end if;

  new.player_id    := v_re.player_id;
  new.keeper_round := v_cost;
  return new;
end $$;

create trigger keeper_rules
  before insert or update on keeper_selections
  for each row execute function enforce_keeper_rules();

-- Commissioner action: lock in keepers for the new season.
--  * non-kept players are released to the pool
--  * kept players' years_kept goes up by one
--  * keeper draft-pick placeholders are created at each keeper's cost round
--  * the league rolls forward to the new season
create function finalize_keepers(p_league uuid, p_season int) returns int
language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  if not is_commissioner(p_league) then
    raise exception 'Only the commissioner can finalize keepers';
  end if;
  if exists (select 1 from draft_picks where league_id = p_league and season = p_season and is_keeper) then
    raise exception 'Keepers for % were already finalized', p_season;
  end if;

  update roster_entries
     set active = false
   where league_id = p_league and active
     and id not in (select roster_entry_id from keeper_selections
                     where league_id = p_league and season = p_season);

  update roster_entries re
     set years_kept = re.years_kept + 1
    from keeper_selections ks
   where ks.roster_entry_id = re.id and ks.league_id = p_league and ks.season = p_season;

  insert into draft_picks (league_id, season, round, team_id, player_id, is_keeper)
  select league_id, season, keeper_round, team_id, player_id, true
    from keeper_selections
   where league_id = p_league and season = p_season;
  get diagnostics v_n = row_count;

  update leagues set current_season = p_season where id = p_league;
  return v_n;
end $$;

-- ---------------------------------------------------------------------
-- 5. Weekly lineups and matchups
-- ---------------------------------------------------------------------
create table lineups (
  team_id   uuid not null references teams(id) on delete cascade,
  season    int  not null,
  week      int  not null,
  player_id text not null references players(id),
  slot      text not null check (slot in ('QB','RB','WR','TE','FLEX','K','BN','IR')),
  primary key (team_id, season, week, player_id)
);

create table matchups (
  id           uuid primary key default gen_random_uuid(),
  league_id    uuid not null references leagues(id) on delete cascade,
  season       int  not null,
  week         int  not null,
  home_team_id uuid not null references teams(id),
  away_team_id uuid not null references teams(id),
  check (home_team_id <> away_team_id),
  unique (league_id, season, week, home_team_id),
  unique (league_id, season, week, away_team_id)
);

create function player_game_kickoff(p_player text, p_season int, p_week int) returns timestamptz
language sql stable security definer set search_path = public as $$
  select g.kickoff_time
    from nfl_games g
    join players pl on pl.nfl_team in (g.home_abbr, g.away_abbr)
   where pl.id = p_player and g.season = p_season and g.season_type = 2 and g.week = p_week
   limit 1;
$$;

-- Lineup lock: a player can't be added/moved/removed once their game has kicked off.
-- Commissioners and server-side (no auth.uid) calls bypass the lock.
create function enforce_lineup_rules() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_ko timestamptz;
begin
  if auth.uid() is null or is_commissioner(team_league(coalesce(new.team_id, old.team_id))) then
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
    if not exists (select 1 from roster_entries
                    where team_id = new.team_id and player_id = new.player_id and active) then
      raise exception 'That player is not on this roster';
    end if;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

create trigger lineup_rules
  before insert or update or delete on lineups
  for each row execute function enforce_lineup_rules();

-- ---------------------------------------------------------------------
-- 6. Fantasy scoring (computed live from raw stats + each league's settings)
-- ---------------------------------------------------------------------
create function calc_fantasy_points(s player_game_stats, sc jsonb) returns numeric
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
    + (s.fg_att - s.fg_made) * coalesce((sc->>'fg_miss')::numeric, -1)
    + s.xp_made  * coalesce((sc->>'xp')::numeric,       1)
    + case when s.pass_yds >= 300 then coalesce((sc->>'bonus_pass_300')::numeric, 0)  else 0 end
    + case when s.rush_yds >= 100 then coalesce((sc->>'bonus_rush_100')::numeric, 0)  else 0 end
    + case when s.rec_yds  >= 100 then coalesce((sc->>'bonus_rec_100')::numeric, 0)   else 0 end
  , 2)
$$;

-- Points per player per league (each league applies its own scoring settings).
-- security_invoker => RLS on leagues limits this to leagues the caller belongs to.
create view v_player_week_points with (security_invoker = true) as
select
  l.id as league_id, s.player_id, g.season, g.week, g.id as game_id,
  calc_fantasy_points(s, l.scoring_settings) as points
from player_game_stats s
join nfl_games g on g.id = s.game_id and g.season_type = 2
cross join leagues l;

-- Every lineup row with live points + game status (drives the matchup screen)
create view v_lineup_points with (security_invoker = true) as
select
  lu.team_id, t.league_id, lu.season, lu.week, lu.player_id, lu.slot,
  pl.full_name, pl.position, pl.nfl_team,
  coalesce(p.points, 0) as points,
  g.id as game_id, g.status as game_status, g.kickoff_time, g.period, g.clock
from lineups lu
join teams   t  on t.id = lu.team_id
join players pl on pl.id = lu.player_id
left join v_player_week_points p
       on p.league_id = t.league_id and p.player_id = lu.player_id
      and p.season = lu.season and p.week = lu.week
left join nfl_games g
       on g.season = lu.season and g.season_type = 2 and g.week = lu.week
      and pl.nfl_team in (g.home_abbr, g.away_abbr);

-- Team totals count starters only (not BN / IR)
create view v_team_week_points with (security_invoker = true) as
select league_id, team_id, season, week,
       coalesce(sum(points) filter (where slot not in ('BN', 'IR')), 0) as points
from v_lineup_points
group by league_id, team_id, season, week;

create view v_matchup_scores with (security_invoker = true) as
select
  m.id as matchup_id, m.league_id, m.season, m.week,
  m.home_team_id, m.away_team_id,
  coalesce(h.points, 0) as home_points,
  coalesce(a.points, 0) as away_points
from matchups m
left join v_team_week_points h on h.team_id = m.home_team_id and h.season = m.season and h.week = m.week
left join v_team_week_points a on a.team_id = m.away_team_id and a.season = m.season and a.week = m.week;

-- ---------------------------------------------------------------------
-- 7. RPCs (the only way to create/join leagues and add/drop players)
-- ---------------------------------------------------------------------
create function create_league(p_name text, p_season int, p_team_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_league uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  insert into leagues (name, current_season, created_by)
  values (p_name, p_season, auth.uid()) returning id into v_league;
  insert into league_members (league_id, user_id, role) values (v_league, auth.uid(), 'commissioner');
  insert into teams (league_id, owner_id, name) values (v_league, auth.uid(), p_team_name);
  return v_league;
end $$;

create function join_league(p_code text, p_team_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_league leagues; v_cnt int; v_team uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  select * into v_league from leagues where invite_code = lower(trim(p_code));
  if not found then raise exception 'Invalid invite code'; end if;
  select count(*) into v_cnt from league_members where league_id = v_league.id;
  if v_cnt >= v_league.num_teams then raise exception 'This league is full'; end if;
  insert into league_members (league_id, user_id) values (v_league.id, auth.uid());
  insert into teams (league_id, owner_id, name) values (v_league.id, auth.uid(), p_team_name)
    returning id into v_team;
  return v_team;
end $$;

-- Free-agent / waiver pickup. Always starts with years_kept = 0 and no draft round,
-- so owners can't give a player a cheaper keeper cost by writing roster rows directly.
create function add_player(p_team uuid, p_player text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_league uuid; v_id uuid;
begin
  v_league := team_league(p_team);
  if not (owns_team(p_team) or is_commissioner(v_league)) then
    raise exception 'Not allowed';
  end if;
  insert into roster_entries (league_id, team_id, player_id, acquired_via)
  values (v_league, p_team, p_player, 'free_agent') returning id into v_id;
  return v_id;
end $$;

create function drop_player(p_entry uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_re roster_entries;
begin
  select * into v_re from roster_entries where id = p_entry and active;
  if not found then raise exception 'Roster entry not found'; end if;
  if not (owns_team(v_re.team_id) or is_commissioner(v_re.league_id)) then
    raise exception 'Not allowed';
  end if;
  update roster_entries set active = false where id = p_entry;
  -- clear this player from any lineup whose game hasn't kicked off yet (locked history is kept)
  delete from lineups lu
   where lu.team_id = v_re.team_id and lu.player_id = v_re.player_id
     and coalesce(player_game_kickoff(lu.player_id, lu.season, lu.week), 'infinity') > now();
end $$;

revoke all on function create_league(text, int, text)   from public, anon;
revoke all on function join_league(text, text)          from public, anon;
revoke all on function add_player(uuid, text)           from public, anon;
revoke all on function drop_player(uuid)                from public, anon;
revoke all on function finalize_keepers(uuid, int)      from public, anon;
grant execute on function create_league(text, int, text) to authenticated;
grant execute on function join_league(text, text)        to authenticated;
grant execute on function add_player(uuid, text)         to authenticated;
grant execute on function drop_player(uuid)              to authenticated;
grant execute on function finalize_keepers(uuid, int)    to authenticated;

-- ---------------------------------------------------------------------
-- 8. Row Level Security
-- ---------------------------------------------------------------------
alter table profiles          enable row level security;
alter table leagues           enable row level security;
alter table league_members    enable row level security;
alter table teams             enable row level security;
alter table players           enable row level security;
alter table nfl_games         enable row level security;
alter table player_game_stats enable row level security;
alter table poll_state        enable row level security;   -- no policies: service role only
alter table roster_entries    enable row level security;
alter table draft_picks       enable row level security;
alter table keeper_selections enable row level security;
alter table lineups           enable row level security;
alter table matchups          enable row level security;

-- profiles: everyone signed in can see display names; you edit only your own
create policy profiles_read   on profiles for select to authenticated using (true);
create policy profiles_update on profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- leagues: members read; commissioner edits settings (creation goes through create_league)
create policy leagues_read   on leagues for select to authenticated using (is_league_member(id));
create policy leagues_update on leagues for update to authenticated
  using (is_commissioner(id)) with check (is_commissioner(id));
create policy leagues_delete on leagues for delete to authenticated using (is_commissioner(id));

-- members: members read; you can leave; commissioner can remove people
create policy members_read   on league_members for select to authenticated using (is_league_member(league_id));
create policy members_delete on league_members for delete to authenticated
  using (user_id = auth.uid() or is_commissioner(league_id));

-- teams
create policy teams_read   on teams for select to authenticated using (is_league_member(league_id));
create policy teams_update on teams for update to authenticated
  using (owner_id = auth.uid() or is_commissioner(league_id))
  with check (owner_id = auth.uid() or is_commissioner(league_id));
create policy teams_delete on teams for delete to authenticated using (is_commissioner(league_id));

-- NFL data: any signed-in user reads; writes only via service role (bypasses RLS)
create policy players_read    on players           for select to authenticated using (true);
create policy games_read      on nfl_games         for select to authenticated using (true);
create policy game_stats_read on player_game_stats for select to authenticated using (true);

-- rosters / draft / matchups: members read; commissioner writes (owners use the RPCs)
create policy roster_read  on roster_entries for select to authenticated using (is_league_member(league_id));
create policy roster_write on roster_entries for all    to authenticated
  using (is_commissioner(league_id)) with check (is_commissioner(league_id));

create policy draft_read  on draft_picks for select to authenticated using (is_league_member(league_id));
create policy draft_write on draft_picks for all    to authenticated
  using (is_commissioner(league_id)) with check (is_commissioner(league_id));

create policy matchups_read  on matchups for select to authenticated using (is_league_member(league_id));
create policy matchups_write on matchups for all    to authenticated
  using (is_commissioner(league_id)) with check (is_commissioner(league_id));

-- keepers: members read; the team owner (or commissioner) writes; triggers enforce the rules
create policy keepers_read  on keeper_selections for select to authenticated using (is_league_member(league_id));
create policy keepers_write on keeper_selections for all    to authenticated
  using (owns_team(team_id) or is_commissioner(league_id))
  with check (owns_team(team_id) or is_commissioner(league_id));

-- lineups: members read; owner/commissioner writes; trigger enforces lock + roster membership
create policy lineups_read  on lineups for select to authenticated using (is_league_member(team_league(team_id)));
create policy lineups_write on lineups for all    to authenticated
  using (owns_team(team_id) or is_commissioner(team_league(team_id)))
  with check (owns_team(team_id) or is_commissioner(team_league(team_id)));
