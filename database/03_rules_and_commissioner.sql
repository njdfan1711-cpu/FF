-- =====================================================================
-- 03: League rules (your keeper rules), draft order + board, commissioner tools
-- Run AFTER 01_schema.sql (any time before or after 02). Safe to run once.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Settings: new/renamed columns and your league's defaults
-- ---------------------------------------------------------------------
drop view if exists v_keeper_candidates;

alter table leagues rename column undrafted_base_round to undrafted_keeper_round;

alter table leagues
  add column min_keeper_draft_round int     not null default 4 check (min_keeper_draft_round >= 1),
  add column keeper_selection_open  boolean not null default false,
  add column draft_type             text    not null default 'snake' check (draft_type in ('snake', 'linear'));

alter table leagues alter column max_keepers          set default 2;
alter table leagues alter column max_keeper_years     set default 2;
alter table leagues alter column keeper_round_escalation set default 1;
alter table leagues alter column undrafted_keeper_round  set default 16;
alter table leagues alter column draft_rounds         set default 16;

-- ---------------------------------------------------------------------
-- 2. Keeper cost + eligibility in ONE place (used by the view and the trigger)
--    Drafted player, kept for the Nth time:  cost = draft_round - escalation * N
--    Never-drafted player (free agent):      flat undrafted_keeper_round
-- ---------------------------------------------------------------------
create function keeper_eval(p_re roster_entries, p_l leagues,
                            out cost_round int, out ineligible_reason text)
language plpgsql stable as $$
begin
  if p_re.draft_round is null then
    cost_round := p_l.undrafted_keeper_round;
  else
    cost_round := p_re.draft_round - p_l.keeper_round_escalation * (p_re.years_kept + 1);
  end if;

  ineligible_reason := case
    when not p_l.keepers_enabled then 'Keepers are turned off in this league'
    when p_l.max_keeper_years is not null and p_re.years_kept >= p_l.max_keeper_years
      then 'Already kept the maximum number of times'
    when p_re.draft_round is not null and p_re.draft_round < p_l.min_keeper_draft_round
      then format('Drafted before round %s', p_l.min_keeper_draft_round)
    when cost_round < 1 then 'Keeper cost would be earlier than round 1'
    else null
  end;
end $$;

create view v_keeper_candidates with (security_invoker = true) as
select
  re.id as roster_entry_id, re.league_id, re.team_id, re.player_id,
  p.full_name, p.position, p.nfl_team,
  re.draft_round, re.years_kept,
  ke.cost_round, ke.ineligible_reason
from roster_entries re
join leagues l on l.id = re.league_id
join players p on p.id = re.player_id
cross join lateral keeper_eval(re, l) ke
where re.active;

create or replace function enforce_keeper_rules() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_re   roster_entries;
  v_l    leagues;
  v_ev   record;
  v_cnt  int;
  v_priv boolean;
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
    raise exception 'Keepers are turned off in this league';
  end if;

  -- commissioner (and server-side calls) may act outside the selection window
  v_priv := auth.uid() is null or is_commissioner(v_l.id);
  if not v_priv then
    if not v_l.keeper_selection_open then
      raise exception 'Keeper selection is not open right now';
    end if;
    if v_l.keeper_deadline is not null and now() > v_l.keeper_deadline then
      raise exception 'The keeper deadline has passed';
    end if;
  end if;

  select * into v_ev from keeper_eval(v_re, v_l);
  if v_ev.ineligible_reason is not null then
    raise exception '%', v_ev.ineligible_reason;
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
       and keeper_round = v_ev.cost_round and id <> new.id
  ) then
    raise exception 'You already have a keeper costing round %', v_ev.cost_round;
  end if;

  new.player_id    := v_re.player_id;
  new.keeper_round := v_ev.cost_round;
  return new;
end $$;

-- ---------------------------------------------------------------------
-- 3. Commissioner activity log (members can read it; only the system writes it)
-- ---------------------------------------------------------------------
create table commissioner_log (
  id         uuid primary key default gen_random_uuid(),
  league_id  uuid not null references leagues(id) on delete cascade,
  actor      uuid references profiles(id) on delete set null,
  action     text not null,
  detail     jsonb,
  created_at timestamptz not null default now()
);
create index commissioner_log_idx on commissioner_log (league_id, created_at desc);
alter table commissioner_log enable row level security;
create policy log_read on commissioner_log for select to authenticated using (is_league_member(league_id));

create function log_commissioner(p_league uuid, p_action text, p_detail jsonb) returns void
language sql security definer set search_path = public as $$
  insert into commissioner_log (league_id, actor, action, detail)
  values (p_league, auth.uid(), p_action, p_detail);
$$;
revoke all on function log_commissioner(uuid, text, jsonb) from public, anon, authenticated;

create function log_league_changes() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_diff jsonb;
begin
  if auth.uid() is null or coalesce(current_setting('app.skip_log', true), '') = '1' then
    return new;
  end if;
  select jsonb_object_agg(n.key, jsonb_build_object('from', o.value, 'to', n.value))
    into v_diff
    from jsonb_each(to_jsonb(new)) n
    join jsonb_each(to_jsonb(old)) o using (key)
   where n.value is distinct from o.value;
  if v_diff is not null then
    perform log_commissioner(new.id, 'settings_changed', v_diff);
  end if;
  return new;
end $$;

create trigger league_changes_log after update on leagues
  for each row execute function log_league_changes();

create function log_roster_changes() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_league uuid := coalesce(new.league_id, old.league_id);
  v_pid    text := coalesce(new.player_id, old.player_id);
  v_pname  text;
  v_tname  text;
begin
  if auth.uid() is null or coalesce(current_setting('app.skip_log', true), '') = '1'
     or not is_commissioner(v_league) then
    return coalesce(new, old);
  end if;

  select full_name into v_pname from players where id = v_pid;
  select name into v_tname from teams where id = coalesce(new.team_id, old.team_id);

  if tg_op = 'INSERT' then
    perform log_commissioner(v_league, 'roster_add', jsonb_build_object(
      'player', v_pname, 'team', v_tname, 'draft_round', new.draft_round, 'years_kept', new.years_kept));
  elsif tg_op = 'UPDATE' then
    if (old.team_id, old.draft_round, old.years_kept, old.active)
       is distinct from (new.team_id, new.draft_round, new.years_kept, new.active) then
      perform log_commissioner(v_league, 'roster_edit', jsonb_build_object(
        'player', v_pname, 'team', v_tname,
        'before', jsonb_build_object('team_id', old.team_id, 'draft_round', old.draft_round,
                                     'years_kept', old.years_kept, 'active', old.active),
        'after',  jsonb_build_object('team_id', new.team_id, 'draft_round', new.draft_round,
                                     'years_kept', new.years_kept, 'active', new.active)));
    end if;
  else
    perform log_commissioner(v_league, 'roster_remove', jsonb_build_object('player', v_pname, 'team', v_tname));
  end if;
  return coalesce(new, old);
end $$;

create trigger roster_changes_log after insert or update or delete on roster_entries
  for each row execute function log_roster_changes();

-- ---------------------------------------------------------------------
-- 4. Draft: order, board generation, and picks that add/undo roster entries
-- ---------------------------------------------------------------------
create table draft_order (
  league_id uuid not null references leagues(id) on delete cascade,
  season    int  not null,
  position  int  not null check (position >= 1),
  team_id   uuid not null references teams(id) on delete cascade,
  primary key (league_id, season, position),
  unique (league_id, season, team_id)
);
alter table draft_order enable row level security;
create policy draft_order_read on draft_order for select to authenticated using (is_league_member(league_id));

create function set_draft_order(p_league uuid, p_season int, p_team_ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can set the draft order'; end if;
  if coalesce(array_length(p_team_ids, 1), 0) <> (select count(*) from teams where league_id = p_league)
     or (select count(distinct x) from unnest(p_team_ids) x) <> array_length(p_team_ids, 1)
     or exists (select 1 from unnest(p_team_ids) x where team_league(x) is distinct from p_league) then
    raise exception 'The draft order must include every team in the league exactly once';
  end if;
  delete from draft_order where league_id = p_league and season = p_season;
  insert into draft_order (league_id, season, position, team_id)
  select p_league, p_season, ord, id from unnest(p_team_ids) with ordinality as t(id, ord);
  perform log_commissioner(p_league, 'draft_order_set', jsonb_build_object('season', p_season));
end $$;

create function randomize_draft_order(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can set the draft order'; end if;
  perform set_draft_order(p_league, p_season,
    (select array_agg(id order by random()) from teams where league_id = p_league));
end $$;

-- Builds the empty draft board (every round x every team, snake or linear).
-- Keeper placeholders are slotted into the pick their team owns in the keeper's round.
create function generate_draft_board(p_league uuid, p_season int) returns int
language plpgsql security definer set search_path = public as $$
declare
  v_l leagues; v_n int; r int; i int; v_team uuid; v_overall int;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can build the draft board'; end if;
  select * into v_l from leagues where id = p_league;
  select count(*) into v_n from draft_order where league_id = p_league and season = p_season;
  if v_n = 0 or v_n <> (select count(*) from teams where league_id = p_league) then
    raise exception 'Set the draft order for every team first';
  end if;
  if exists (select 1 from draft_picks where league_id = p_league and season = p_season
              and not is_keeper and player_id is not null) then
    raise exception 'The draft has already started';
  end if;

  delete from draft_picks where league_id = p_league and season = p_season and not is_keeper;
  update draft_picks set pick_in_round = null, overall = null
   where league_id = p_league and season = p_season and is_keeper;

  for r in 1..v_l.draft_rounds loop
    for i in 1..v_n loop
      select team_id into v_team from draft_order
       where league_id = p_league and season = p_season
         and position = case when v_l.draft_type = 'snake' and r % 2 = 0 then v_n - i + 1 else i end;
      v_overall := (r - 1) * v_n + i;

      update draft_picks set pick_in_round = i, overall = v_overall
       where id = (select id from draft_picks
                    where league_id = p_league and season = p_season and is_keeper
                      and team_id = v_team and round = r and overall is null
                    limit 1);
      if not found then
        insert into draft_picks (league_id, season, round, pick_in_round, overall, team_id)
        values (p_league, p_season, r, i, v_overall, v_team);
      end if;
    end loop;
  end loop;

  perform log_commissioner(p_league, 'draft_board_built', jsonb_build_object('season', p_season));
  return v_n * v_l.draft_rounds;
end $$;

-- Recording a pick adds the player to that team (cost basis = the round); clearing or changing it undoes that.
create or replace function on_draft_pick() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_pname text; v_tname text;
begin
  if new.is_keeper then return new; end if;

  if tg_op = 'UPDATE' and old.player_id is distinct from new.player_id and old.player_id is not null then
    perform set_config('app.skip_log', '1', true);
    update roster_entries set active = false
     where league_id = old.league_id and player_id = old.player_id and active
       and acquired_via = 'draft' and draft_round = old.round;
  end if;

  if new.player_id is not null and (tg_op = 'INSERT' or old.player_id is distinct from new.player_id) then
    perform set_config('app.skip_log', '1', true);
    insert into roster_entries (league_id, team_id, player_id, acquired_via, draft_round)
    values (new.league_id, new.team_id, new.player_id, 'draft', new.round);

    if auth.uid() is not null and is_commissioner(new.league_id) then
      select full_name into v_pname from players where id = new.player_id;
      select name into v_tname from teams where id = new.team_id;
      perform log_commissioner(new.league_id, 'draft_pick', jsonb_build_object(
        'round', new.round, 'overall', new.overall, 'player', v_pname, 'team', v_tname));
    end if;
  end if;
  return new;
end $$;

drop trigger draft_pick_adds_roster_entry on draft_picks;
create trigger draft_pick_adds_roster_entry
  after insert or update of player_id on draft_picks
  for each row execute function on_draft_pick();

-- ---------------------------------------------------------------------
-- 5. More commissioner RPCs
-- ---------------------------------------------------------------------
-- finalize_keepers now also closes keeper selection and writes the log
create or replace function finalize_keepers(p_league uuid, p_season int) returns int
language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  if not is_commissioner(p_league) then
    raise exception 'Only the commissioner can finalize keepers';
  end if;
  if exists (select 1 from draft_picks where league_id = p_league and season = p_season and is_keeper) then
    raise exception 'Keepers for % were already finalized', p_season;
  end if;

  perform set_config('app.skip_log', '1', true);

  update roster_entries set active = false
   where league_id = p_league and active
     and id not in (select roster_entry_id from keeper_selections
                     where league_id = p_league and season = p_season);

  update roster_entries re set years_kept = re.years_kept + 1
    from keeper_selections ks
   where ks.roster_entry_id = re.id and ks.league_id = p_league and ks.season = p_season;

  insert into draft_picks (league_id, season, round, team_id, player_id, is_keeper)
  select league_id, season, keeper_round, team_id, player_id, true
    from keeper_selections
   where league_id = p_league and season = p_season;
  get diagnostics v_n = row_count;

  update leagues set current_season = p_season, keeper_selection_open = false where id = p_league;

  perform log_commissioner(p_league, 'keepers_finalized', jsonb_build_object('season', p_season, 'keepers', v_n));
  return v_n;
end $$;

-- add/drop by owners are normal activity: don't log them as commissioner actions
create or replace function add_player(p_team uuid, p_player text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_league uuid; v_id uuid;
begin
  v_league := team_league(p_team);
  if not (owns_team(p_team) or is_commissioner(v_league)) then raise exception 'Not allowed'; end if;
  if owns_team(p_team) then perform set_config('app.skip_log', '1', true); end if;
  insert into roster_entries (league_id, team_id, player_id, acquired_via)
  values (v_league, p_team, p_player, 'free_agent') returning id into v_id;
  return v_id;
end $$;

create or replace function drop_player(p_entry uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_re roster_entries;
begin
  select * into v_re from roster_entries where id = p_entry and active;
  if not found then raise exception 'Roster entry not found'; end if;
  if not (owns_team(v_re.team_id) or is_commissioner(v_re.league_id)) then raise exception 'Not allowed'; end if;
  if owns_team(v_re.team_id) then perform set_config('app.skip_log', '1', true); end if;
  update roster_entries set active = false where id = p_entry;
  delete from lineups lu
   where lu.team_id = v_re.team_id and lu.player_id = v_re.player_id
     and coalesce(player_game_kickoff(lu.player_id, lu.season, lu.week), 'infinity') > now();
end $$;

-- Commissioner moves a player to another team (a trade). Draft round and keeper history travel with him.
create function move_player(p_entry uuid, p_to_team uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_re roster_entries;
begin
  select * into v_re from roster_entries where id = p_entry and active;
  if not found then raise exception 'Roster entry not found'; end if;
  if not is_commissioner(v_re.league_id) then raise exception 'Only the commissioner can move players'; end if;
  if team_league(p_to_team) is distinct from v_re.league_id then raise exception 'That team is in a different league'; end if;
  update roster_entries set team_id = p_to_team, acquired_via = 'trade' where id = p_entry;
  delete from lineups lu
   where lu.team_id = v_re.team_id and lu.player_id = v_re.player_id
     and coalesce(player_game_kickoff(lu.player_id, lu.season, lu.week), 'infinity') > now();
end $$;

create function set_member_role(p_league uuid, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can change roles'; end if;
  if p_role not in ('commissioner', 'member') then raise exception 'Unknown role'; end if;
  if p_role = 'member' and not exists (
       select 1 from league_members where league_id = p_league and role = 'commissioner' and user_id <> p_user) then
    raise exception 'A league needs at least one commissioner';
  end if;
  update league_members set role = p_role where league_id = p_league and user_id = p_user;
  perform log_commissioner(p_league, 'role_changed', jsonb_build_object(
    'member', (select display_name from profiles where id = p_user), 'role', p_role));
end $$;

create function regenerate_invite_code(p_league uuid) returns text
language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can do that'; end if;
  v_code := substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  update leagues set invite_code = v_code where id = p_league;
  return v_code;
end $$;

revoke all on function set_draft_order(uuid, int, uuid[])  from public, anon;
revoke all on function randomize_draft_order(uuid, int)    from public, anon;
revoke all on function generate_draft_board(uuid, int)     from public, anon;
revoke all on function move_player(uuid, uuid)             from public, anon;
revoke all on function set_member_role(uuid, uuid, text)   from public, anon;
revoke all on function regenerate_invite_code(uuid)        from public, anon;
grant execute on function set_draft_order(uuid, int, uuid[]) to authenticated;
grant execute on function randomize_draft_order(uuid, int)   to authenticated;
grant execute on function generate_draft_board(uuid, int)    to authenticated;
grant execute on function move_player(uuid, uuid)            to authenticated;
grant execute on function set_member_role(uuid, uuid, text)  to authenticated;
grant execute on function regenerate_invite_code(uuid)       to authenticated;
