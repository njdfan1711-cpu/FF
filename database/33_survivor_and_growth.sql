-- =====================================================================
-- 33: Free Survivor pools + Survivor-to-paying-customer tracking
--   * Anyone with an account can start or join a pool. No payment, no team limit.
--   * One pick a week, each team once per season. A loss, a tie or a missed week eliminates you.
--   * Picks are hidden until that game kicks off. The pool organizer sees all and can fix picks.
--   * All writes go through the functions below; browsers cannot write to these tables.
-- Safe to run again. Run after 32.
-- =====================================================================

create table if not exists survivor_pools (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  season      int  not null,
  start_week  int  not null,
  invite_code text not null unique default substr(replace(gen_random_uuid()::text, '-', ''), 1, 8),
  created_by  uuid not null references profiles(id) on delete cascade,
  league_id   uuid references leagues(id) on delete set null,   -- fantasy league the organizer started from this pool
  created_at  timestamptz not null default now()
);
create table if not exists survivor_entries (
  pool_id   uuid not null references survivor_pools(id) on delete cascade,
  user_id   uuid not null references profiles(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (pool_id, user_id)
);
create table if not exists survivor_picks (
  pool_id    uuid not null,
  user_id    uuid not null,
  week       int  not null check (week between 1 and 18),
  team       text not null,
  game_id    text not null references nfl_games(id),
  updated_at timestamptz not null default now(),
  primary key (pool_id, user_id, week),
  unique (pool_id, user_id, team),
  foreign key (pool_id, user_id) references survivor_entries(pool_id, user_id) on delete cascade
);
-- milestones are stored on their own, so deleting a league or pool does not erase history
create table if not exists growth_events (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references profiles(id) on delete cascade,
  event      text not null check (event in ('survivor_joined', 'league_cta_click', 'league_created', 'league_joined', 'league_paid')),
  ref_id     uuid,
  amount_cents int,
  created_at timestamptz not null default now()
);
create index if not exists growth_events_user_idx on growth_events (user_id, event, created_at);
create table if not exists platform_admins (user_id uuid primary key references profiles(id) on delete cascade);

alter table survivor_pools   enable row level security;
alter table survivor_entries enable row level security;
alter table survivor_picks   enable row level security;
alter table growth_events    enable row level security;
alter table platform_admins  enable row level security;
-- no policies on purpose: everything is reached through the functions below
revoke all on survivor_pools, survivor_entries, survivor_picks, growth_events, platform_admins from anon, authenticated;
grant all on survivor_pools, survivor_entries, survivor_picks, growth_events, platform_admins to service_role;

-- ---------------------------------------------------------------- tracking
create or replace function growth_on_survivor() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into growth_events (user_id, event, ref_id) values (new.user_id, 'survivor_joined', new.pool_id);
  return new;
end $$;
drop trigger if exists growth_survivor on survivor_entries;
create trigger growth_survivor after insert on survivor_entries for each row execute function growth_on_survivor();

create or replace function growth_on_member() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into growth_events (user_id, event, ref_id)
  values (new.user_id, case when new.role = 'commissioner' then 'league_created' else 'league_joined' end, new.league_id);
  return new;
end $$;
drop trigger if exists growth_member on league_members;
create trigger growth_member after insert on league_members for each row execute function growth_on_member();

-- real money only: Stripe checkouts and purchased codes (never complimentary upgrades)
create or replace function growth_on_paid() returns trigger language plpgsql security definer set search_path = public as $$
declare v_amount int := new.amount_cents;
begin
  if new.source not in ('stripe', 'code') or new.paid_by is null
     or not exists (select 1 from profiles where id = new.paid_by) then return new; end if;
  if v_amount is null then
    select amount_cents into v_amount from license_codes
     where redeemed_league_id = new.league_id and redeemed_by = new.paid_by order by redeemed_at desc limit 1;
  end if;
  insert into growth_events (user_id, event, ref_id, amount_cents) values (new.paid_by, 'league_paid', new.league_id, v_amount);
  return new;
end $$;
drop trigger if exists growth_paid on league_entitlements;
create trigger growth_paid after insert on league_entitlements for each row execute function growth_on_paid();

-- people who were already in a fantasy league count as existing users, not Survivor conversions
insert into growth_events (user_id, event, ref_id, created_at)
select m.user_id, case when m.role = 'commissioner' then 'league_created' else 'league_joined' end, m.league_id, m.joined_at
  from league_members m
 where not exists (select 1 from growth_events g where g.user_id = m.user_id and g.ref_id = m.league_id
                    and g.event in ('league_created', 'league_joined'));

create or replace function track_league_cta() returns void language sql security definer set search_path = public as $$
  insert into growth_events (user_id, event)
  select auth.uid(), 'league_cta_click'
   where auth.uid() is not null
     and not exists (select 1 from growth_events where user_id = auth.uid() and event = 'league_cta_click'
                      and created_at > now() - interval '1 day')
$$;

create or replace function is_platform_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from platform_admins where user_id = auth.uid())
$$;

-- Funnel of Survivor players who were NOT already in a fantasy league when they first joined a pool.
-- Every later step counts only things that happened after that moment.
create or replace function growth_report() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare result jsonb;
begin
  if auth.uid() is not null and not is_platform_admin() then raise exception 'Not allowed'; end if;
  with s as (
    select user_id, min(created_at) as first_at from growth_events where event = 'survivor_joined' group by user_id
  ), u as (
    select s.user_id, s.first_at,
      exists (select 1 from growth_events g where g.user_id = s.user_id and g.event in ('league_created', 'league_joined')
               and g.created_at < s.first_at) as existing,
      exists (select 1 from growth_events g where g.user_id = s.user_id and g.event = 'league_cta_click' and g.created_at >= s.first_at) as clicked,
      exists (select 1 from growth_events g where g.user_id = s.user_id and g.event = 'league_joined' and g.created_at >= s.first_at) as joined,
      exists (select 1 from growth_events g where g.user_id = s.user_id and g.event = 'league_created' and g.created_at >= s.first_at) as created,
      exists (select 1 from growth_events g where g.user_id = s.user_id and g.event = 'league_paid' and g.created_at >= s.first_at) as paid,
      coalesce((select sum(amount_cents) from growth_events g where g.user_id = s.user_id and g.event = 'league_paid'
                 and g.created_at >= s.first_at), 0) as cents
    from s
  ), m as (
    select to_char(first_at at time zone 'America/New_York', 'YYYY-MM') as month,
           count(*) as players, count(*) filter (where paid) as paid
      from u where not existing group by 1
  )
  select jsonb_build_object(
    'players', count(*) filter (where not existing),
    'existing', count(*) filter (where existing),
    'clicked', count(*) filter (where not existing and clicked),
    'joined', count(*) filter (where not existing and joined),
    'created', count(*) filter (where not existing and created),
    'paid', count(*) filter (where not existing and paid),
    'revenue_cents', coalesce(sum(cents) filter (where not existing), 0),
    'months', coalesce((select jsonb_agg(to_jsonb(m) order by month) from m), '[]'::jsonb))
  into result from u;
  return result;
end $$;

-- ---------------------------------------------------------------- pool actions
create or replace function survivor_next_week(out season int, out week int) language sql stable security definer set search_path = public as $$
  select g.season, g.week from nfl_games g
   where g.season_type = 2
   group by g.season, g.week having min(g.kickoff_time) > now()
   order by g.season, g.week limit 1
$$;

create or replace function survivor_create_pool(p_name text) returns uuid language plpgsql security definer set search_path = public as $$
declare v_next record; v_id uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if length(trim(coalesce(p_name, ''))) not between 1 and 60 then raise exception 'Give the pool a name (60 characters or fewer)'; end if;
  select * into v_next from survivor_next_week();
  if v_next.week is null then raise exception 'There are no upcoming NFL weeks yet. Try again when the new schedule is out.'; end if;
  insert into survivor_pools (name, season, start_week, created_by) values (trim(p_name), v_next.season, v_next.week, auth.uid())
    returning id into v_id;
  insert into survivor_entries (pool_id, user_id) values (v_id, auth.uid());
  return v_id;
end $$;

create or replace function survivor_started(p_pool uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from survivor_pools p join nfl_games g on g.season = p.season and g.week = p.start_week and g.season_type = 2
                  where p.id = p_pool and g.kickoff_time <= now())
$$;

create or replace function survivor_join(p_code text) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  select id into v_id from survivor_pools where invite_code = lower(trim(p_code));
  if v_id is null then raise exception 'Invalid invite code'; end if;
  if exists (select 1 from survivor_entries where pool_id = v_id and user_id = auth.uid()) then return v_id; end if;
  if survivor_started(v_id) then raise exception 'This pool has already kicked off. Ask the organizer for a new one, or start your own.'; end if;
  insert into survivor_entries (pool_id, user_id) values (v_id, auth.uid()) on conflict do nothing;
  return v_id;
end $$;

-- the week an entry was eliminated, or null if still alive
create or replace function survivor_out_week(p_pool uuid, p_user uuid) returns int language sql stable security definer set search_path = public as $$
  select min(w.week)
    from survivor_pools p
    join (select season, week, max(kickoff_time) as last_kickoff from nfl_games where season_type = 2 group by season, week) w
      on w.season = p.season and w.week >= p.start_week
    left join survivor_picks k on k.pool_id = p.id and k.user_id = p_user and k.week = w.week
    left join nfl_games g on g.id = k.game_id
   where p.id = p_pool
     and ((k.week is null and w.last_kickoff <= now())
       or (g.status = 'post' and case when g.home_abbr = k.team then g.home_score <= g.away_score else g.away_score <= g.home_score end))
$$;

-- p_team null clears the pick. The organizer may pass another entrant and may change locked weeks.
create or replace function survivor_set_pick(p_pool uuid, p_week int, p_team text, p_user uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_pool survivor_pools%rowtype; v_user uuid := coalesce(p_user, auth.uid()); v_admin boolean;
  v_game nfl_games%rowtype; v_out int;
begin
  select * into v_pool from survivor_pools where id = p_pool;
  if not found then raise exception 'Pool not found'; end if;
  v_admin := coalesce(v_pool.created_by = auth.uid(), false);
  if auth.uid() is null or (v_user <> auth.uid() and not v_admin) then raise exception 'Not allowed'; end if;
  if not exists (select 1 from survivor_entries where pool_id = p_pool and user_id = v_user) then raise exception 'Not in this pool'; end if;
  if p_week < v_pool.start_week then raise exception 'This pool starts in Week %', v_pool.start_week; end if;
  if not v_admin then
    if exists (select 1 from survivor_picks k join nfl_games g on g.id = k.game_id
                where k.pool_id = p_pool and k.user_id = v_user and k.week = p_week and g.kickoff_time <= now()) then
      raise exception 'Your Week % pick is locked', p_week;
    end if;
    v_out := survivor_out_week(p_pool, v_user);
    if v_out is not null then raise exception 'You were eliminated in Week %', v_out; end if;
  end if;
  if p_team is null then
    delete from survivor_picks where pool_id = p_pool and user_id = v_user and week = p_week;
    return;
  end if;
  select * into v_game from nfl_games
   where season = v_pool.season and season_type = 2 and week = p_week and p_team in (home_abbr, away_abbr) limit 1;
  if not found then raise exception '% does not play in Week %', p_team, p_week; end if;
  if not v_admin and v_game.kickoff_time <= now() then raise exception 'That game has already kicked off'; end if;
  if exists (select 1 from survivor_picks where pool_id = p_pool and user_id = v_user and team = p_team and week <> p_week) then
    raise exception '% is already used in another week', p_team;
  end if;
  insert into survivor_picks (pool_id, user_id, week, team, game_id) values (p_pool, v_user, p_week, p_team, v_game.id)
  on conflict (pool_id, user_id, week) do update set team = excluded.team, game_id = excluded.game_id, updated_at = now();
end $$;

create or replace function survivor_my_pools() returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'season', p.season) order by p.season desc, p.created_at desc), '[]'::jsonb)
    from survivor_pools p join survivor_entries e on e.pool_id = p.id and e.user_id = auth.uid()
$$;

-- everything the pool screen shows; other people's picks appear only after kickoff
create or replace function survivor_pool_view(p_pool uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_pool survivor_pools%rowtype; v_admin boolean; v_entries jsonb;
begin
  if not exists (select 1 from survivor_entries where pool_id = p_pool and user_id = auth.uid()) then raise exception 'Not in this pool'; end if;
  select * into v_pool from survivor_pools where id = p_pool;
  v_admin := v_pool.created_by = auth.uid();
  select jsonb_agg(jsonb_build_object(
      'user_id', e.user_id, 'name', pr.display_name, 'out_week', o.week,
      'picks', coalesce((select jsonb_agg(jsonb_build_object('week', k.week, 'team', k.team,
                 'locked', g.kickoff_time <= now(),
                 'result', case when g.status <> 'post' then null
                               when case when g.home_abbr = k.team then g.home_score > g.away_score else g.away_score > g.home_score end then 'win'
                               else 'loss' end) order by k.week)
                 from survivor_picks k join nfl_games g on g.id = k.game_id
                where k.pool_id = p_pool and k.user_id = e.user_id
                  and (e.user_id = auth.uid() or v_admin or (g.kickoff_time <= now() and (o.week is null or k.week <= o.week)))), '[]'::jsonb))
      order by (o.week is not null), o.week desc, lower(pr.display_name))
    into v_entries
    from survivor_entries e
    join profiles pr on pr.id = e.user_id
    cross join lateral (select survivor_out_week(p_pool, e.user_id) as week) o
   where e.pool_id = p_pool;
  return jsonb_build_object(
    'id', v_pool.id, 'name', v_pool.name, 'season', v_pool.season, 'start_week', v_pool.start_week,
    'invite_code', v_pool.invite_code, 'is_organizer', v_admin, 'started', survivor_started(p_pool),
    'entries', v_entries,
    'league', (select jsonb_build_object('id', l.id, 'name', l.name, 'invite_code', l.invite_code,
                 'member', exists (select 1 from league_members m where m.league_id = l.id and m.user_id = auth.uid()))
                 from leagues l where l.id = v_pool.league_id));
end $$;

-- organizer points the pool at a fantasy league they run, so entrants can join it in one step
create or replace function survivor_link_league(p_pool uuid, p_league uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from survivor_pools where id = p_pool and created_by = auth.uid()) or not is_commissioner(p_league) then
    raise exception 'Not allowed';
  end if;
  update survivor_pools set league_id = p_league where id = p_pool;
end $$;

-- ---------------------------------------------------------------- access
do $$
declare f text;
begin
  foreach f in array array['growth_on_survivor()', 'growth_on_member()', 'growth_on_paid()', 'survivor_next_week()',
    'survivor_started(uuid)', 'survivor_out_week(uuid, uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['track_league_cta()', 'is_platform_admin()', 'growth_report()', 'survivor_create_pool(text)',
    'survivor_join(text)', 'survivor_set_pick(uuid, int, text, uuid)', 'survivor_my_pools()', 'survivor_pool_view(uuid)',
    'survivor_link_league(uuid, uuid)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';

-- ONE-TIME: give yourself the Growth screen (replace the email, remove the leading "--", run):
-- insert into platform_admins select id from auth.users where email = 'YOU@EXAMPLE.COM' on conflict do nothing;
