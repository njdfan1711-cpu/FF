-- =====================================================================
-- 31: Billing and league upgrades  ("free to build, pay to play")
--
--   * Anyone can create a league, invite teams, set rules and run the draft for free.
--   * A league is FREE FOR THE WHOLE SEASON when it has 8 teams or fewer, standard scoring and
--     no IDP. Anything beyond that needs a one-time payment per league, per season, before the
--     season can start: the regular-season schedule and guillotine cuts are blocked until then.
--     Playoff games are never blocked: a league that already has its schedule can always finish its season.
--   * Price: $39 through July 31, 2027 (Eastern time), $49 after that (unlocked_price_cents).
--   * Payment is recorded by the server only (Stripe webhook, or a prepaid upgrade code).
--     Browsers can never write to the billing tables, so a league cannot upgrade itself.
--   * Leagues that already exist when you run this file are marked complimentary for every season.
--
-- To change what is free or paid, edit league_paid_reasons() below.
-- Safe to run again. Run after 30.
-- =====================================================================

-- ---------- tables (created once) ----------
do $$
begin
  if to_regclass('public.league_entitlements') is null then
    create table league_entitlements (
      id                uuid primary key default gen_random_uuid(),
      league_id         uuid not null references leagues(id) on delete cascade,
      season            int,                       -- null = every season (complimentary / founding leagues)
      source            text not null check (source in ('stripe', 'code', 'comp')),
      amount_cents      int,
      currency          text default 'usd',
      stripe_session_id text unique,
      paid_by           uuid references auth.users(id) on delete set null,
      note              text,
      created_at        timestamptz not null default now()
    );
    create table license_codes (
      id                 uuid primary key default gen_random_uuid(),
      code               text not null unique,
      stripe_session_id  text unique,
      amount_cents       int,
      email              text,
      created_at         timestamptz not null default now(),
      redeemed_at        timestamptz,
      redeemed_league_id uuid references leagues(id) on delete set null,
      redeemed_by        uuid references auth.users(id) on delete set null
    );
    -- every league that exists today keeps working without paying (remove a row to bill that league)
    insert into league_entitlements (league_id, season, source, note)
    select id, null, 'comp', 'Existing league when billing was added' from leagues;
  end if;
end $$;

create unique index if not exists league_entitlements_one_per_season on league_entitlements (league_id, coalesce(season, -1));

alter table league_entitlements enable row level security;
alter table license_codes       enable row level security;
drop policy if exists entitlements_read on league_entitlements;
create policy entitlements_read on league_entitlements for select to authenticated using (is_league_member(league_id));
-- license_codes has no policies on purpose: nobody can read it from the browser

revoke all on league_entitlements, license_codes from anon, authenticated;
grant select on league_entitlements to authenticated;
grant all on league_entitlements, license_codes to service_role;

-- ---------- price ----------
create or replace function unlocked_price_cents(p_at timestamptz default now()) returns int
language sql stable as $$
  select case when p_at < (timestamp '2027-08-01 00:00:00' at time zone 'America/New_York') then 3900 else 4900 end
$$;

-- ---------- what is free ----------
-- The default scoring: a copy of DEFAULT_SCORING in src/lib/rules.js. Keep the two in step if you ever change the defaults.
create or replace function default_scoring() returns jsonb language sql immutable as $$
  select '{"pass_yd":0.04,"pass_td":4,"pass_int":-2,"pass_sack":0,"pass_cmp":0,"pass_inc":0,
           "rush_att":0,"rush_yd":0.1,"rush_td":6,"rec":1,"rec_yd":0.1,"rec_td":6,
           "fum_lost":-2,"kr_yd":0,"pr_yd":0,"fg":3,"fg_yd":0,"fg_bonus_40":0,"fg_bonus_50":0,"fg_miss":-1,"xp":1,"xp_miss":0,"two_pt":0,
           "bonus_pass_300":0,"bonus_rush_100":0,"bonus_rec_100":0,
           "def_sack":1,"def_int":2,"def_fum_rec":2,"def_safety":2,"def_td":6,"st_td":6,"def_blocked_kick":2,
           "idp_solo":0,"idp_ast":0,"idp_tfl":0,"idp_sack":0,"idp_qb_hit":0,"idp_pd":0,"idp_int":0,"idp_int_yd":0,"idp_fum_rec":0,"idp_td":0,
           "def_pa_tiers":[{"max":0,"pts":10},{"max":6,"pts":7},{"max":13,"pts":4},{"max":20,"pts":1},{"max":27,"pts":0},{"max":34,"pts":-1},{"max":9999,"pts":-4}],
           "def_ya_tiers":[]}'::jsonb
$$;

-- standard = nothing differs from the defaults (a missing key means "default"; an unknown key must be zero or empty)
create or replace function scoring_is_standard(p_scoring jsonb) returns boolean language sql immutable as $$
  select not exists (
    select 1 from jsonb_each(coalesce(p_scoring, '{}'::jsonb)) e
     where case when default_scoring() ? e.key
                then default_scoring() -> e.key is distinct from e.value
                else e.value not in ('0'::jsonb, 'null'::jsonb, '""'::jsonb, '[]'::jsonb) end)
$$;

-- Why a league needs the upgrade (empty list = free). EDIT HERE to change what is free.
create or replace function league_paid_reasons(p_league uuid) returns text[]
language plpgsql stable security definer set search_path = public as $$
declare l leagues%rowtype; r text[] := '{}';
begin
  select * into l from leagues where id = p_league;
  if not found then return r; end if;
  if greatest(l.num_teams, (select count(*) from teams where league_id = p_league)) > 8 then r := array_append(r, 'more than 8 teams'); end if;
  if not scoring_is_standard(l.scoring_settings) then r := array_append(r, 'custom scoring'); end if;
  if l.idp_enabled then r := array_append(r, 'IDP defensive players'); end if;
  return r;
end $$;

-- ---------- is the league active for this season? ----------
create or replace function league_active(p_league uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from leagues where id = p_league)
     and (cardinality(league_paid_reasons(p_league)) = 0
          or exists (select 1 from league_entitlements e join leagues l on l.id = e.league_id
                      where e.league_id = p_league and (e.season is null or e.season = l.current_season)))
$$;

create or replace function league_billing_status(p_league uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l leagues%rowtype; r text[]; e league_entitlements%rowtype;
begin
  if auth.uid() is not null and not is_league_member(p_league) then raise exception 'Not a member of this league'; end if;
  select * into l from leagues where id = p_league;
  if not found then raise exception 'League not found'; end if;
  r := league_paid_reasons(p_league);
  select * into e from league_entitlements where league_id = p_league and (season is null or season = l.current_season)
   order by season nulls last limit 1;
  return jsonb_build_object(
    'season', l.current_season,
    'reasons', to_jsonb(r),
    'free_tier', cardinality(r) = 0,
    'paid', found,
    'paid_source', case when found then e.source end,
    'active', cardinality(r) = 0 or found,
    'price_cents', unlocked_price_cents(),
    'early_bird', unlocked_price_cents() < 4900,
    'free_team_limit', 8);
end $$;

-- ---------- the paywall: no season start without the upgrade (playoff games are exempt) ----------
create or replace function billing_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not league_active(new.league_id) then
    raise exception 'Upgrade this league to start the season (Commissioner tools, Upgrade). Building the league and drafting stay free.';
  end if;
  return new;
end $$;
-- regular-season matchups only: bracket games (championship / consolation) are never blocked
create or replace function billing_guard_matchups() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.bracket is null and not league_active(new.league_id) then
    raise exception 'Upgrade this league to start the season (Commissioner tools, Upgrade). Building the league and drafting stay free.';
  end if;
  return new;
end $$;
drop trigger if exists billing_guard on matchups;
create trigger billing_guard before insert on matchups for each row execute function billing_guard_matchups();
drop trigger if exists billing_guard on guillotine_cuts;
create trigger billing_guard before insert on guillotine_cuts for each row execute function billing_guard();

-- ---------- redeem a prepaid upgrade code (bought on the marketing site) ----------
create or replace function redeem_license(p_league uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')); v_season int; v_id uuid;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can upgrade the league'; end if;
  select current_season into v_season from leagues where id = p_league;
  if exists (select 1 from league_entitlements where league_id = p_league and (season is null or season = v_season)) then
    raise exception 'This league is already upgraded for the % season', v_season;
  end if;
  update license_codes set redeemed_at = now(), redeemed_league_id = p_league, redeemed_by = auth.uid()
   where regexp_replace(code, '[^A-Za-z0-9]', '', 'g') = v_code and redeemed_at is null
   returning id into v_id;
  if v_id is null then raise exception 'That code is not valid or has already been used'; end if;
  insert into league_entitlements (league_id, season, source, paid_by, note) values (p_league, v_season, 'code', auth.uid(), 'Upgrade code');
  perform log_commissioner(p_league, 'league_upgraded', jsonb_build_object('season', v_season, 'how', 'upgrade code'));
  return league_billing_status(p_league);
end $$;

-- ---------- server-only: called by the payment webhook with the service key ----------
create or replace function billing_grant_league(p_session text, p_league uuid, p_season int, p_user uuid, p_amount int, p_currency text)
returns text language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from leagues where id = p_league) then return 'unknown_league'; end if;
  insert into league_entitlements (league_id, season, source, amount_cents, currency, stripe_session_id, paid_by)
  values (p_league, p_season, 'stripe', p_amount, coalesce(p_currency, 'usd'), p_session, p_user)
  on conflict do nothing;
  if found then
    perform log_commissioner(p_league, 'league_upgraded', jsonb_build_object('season', p_season, 'how', 'payment'));
    return 'granted';
  end if;
  return 'already';
end $$;

create or replace function billing_issue_code(p_session text, p_code text, p_amount int, p_email text)
returns text language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  insert into license_codes (code, stripe_session_id, amount_cents, email) values (p_code, p_session, p_amount, p_email)
  on conflict (stripe_session_id) do nothing;
  select code into v_code from license_codes where stripe_session_id = p_session;
  return v_code;
end $$;

-- founder's tool: give a league a free pass. Run in the SQL Editor, for example:
--   select grant_comp('<league id>', null, 'my friends league');     -- every season
--   select grant_comp('<league id>', 2027, 'giveaway');              -- one season
create or replace function grant_comp(p_league uuid, p_season int, p_note text default null) returns void
language sql security definer set search_path = public as $$
  insert into league_entitlements (league_id, season, source, note) values (p_league, p_season, 'comp', p_note) on conflict do nothing
$$;

-- ---------- access ----------
revoke all on function grant_comp(uuid, int, text)                                   from public, anon, authenticated;
revoke all on function billing_grant_league(text, uuid, int, uuid, int, text)       from public, anon, authenticated;
revoke all on function billing_issue_code(text, text, int, text)                    from public, anon, authenticated;
grant execute on function grant_comp(uuid, int, text)                               to service_role;
grant execute on function billing_grant_league(text, uuid, int, uuid, int, text)    to service_role;
grant execute on function billing_issue_code(text, text, int, text)                 to service_role;

revoke all on function redeem_license(uuid, text)         from public, anon;
revoke all on function league_billing_status(uuid)        from public, anon;
revoke all on function billing_guard_matchups()           from public, anon, authenticated;
revoke all on function league_active(uuid)                from public, anon;
revoke all on function league_paid_reasons(uuid)          from public, anon;
revoke all on function unlocked_price_cents(timestamptz)  from public, anon;
grant execute on function redeem_license(uuid, text)         to authenticated;
grant execute on function league_billing_status(uuid)        to authenticated, service_role;
grant execute on function league_active(uuid)                to authenticated, service_role;
grant execute on function league_paid_reasons(uuid)          to authenticated, service_role;
grant execute on function unlocked_price_cents(timestamptz)  to authenticated, service_role;

notify pgrst, 'reload schema';
