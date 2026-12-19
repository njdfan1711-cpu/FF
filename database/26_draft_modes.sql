-- =====================================================================
-- 26: Offline and auction drafts. Run AFTER 25. Safe to run more than once.
--
-- draft_mode on the league: 'live' (the normal draft room), 'offline' or 'auction'.
--
-- OFFLINE: the draft happens somewhere else (in person, a call). There is no pick clock and no auto-pick.
--   Only the commissioner records picks, one at a time in the draft room or by pasting the results in order.
-- AUCTION: every team has a budget. Teams take turns nominating a player, everyone bids, and when the
--   bid clock runs out the high bidder wins the player at that price. Each team must keep enough budget to
--   fill its remaining roster spots at the minimum bid, so the most a team can bid is shown to it.
--   The draft board slots are the roster spots (draft rounds). Dynasty leagues use the winning bid as the salary.
-- =====================================================================

alter table leagues add column if not exists draft_mode text not null default 'live';
alter table leagues drop constraint if exists leagues_draft_mode_check;
alter table leagues add constraint leagues_draft_mode_check check (draft_mode in ('live', 'offline', 'auction'));
alter table leagues add column if not exists auction_budget int not null default 200;
alter table leagues add column if not exists auction_min_bid int not null default 1;
alter table leagues add column if not exists auction_nomination_seconds int not null default 45;
alter table leagues add column if not exists auction_bid_seconds int not null default 20;
alter table leagues drop constraint if exists leagues_auction_budget_check;
alter table leagues add constraint leagues_auction_budget_check check (auction_budget between 1 and 100000);
alter table leagues drop constraint if exists leagues_auction_min_bid_check;
alter table leagues add constraint leagues_auction_min_bid_check check (auction_min_bid between 1 and 1000);
alter table leagues drop constraint if exists leagues_auction_nomination_seconds_check;
alter table leagues add constraint leagues_auction_nomination_seconds_check check (auction_nomination_seconds between 0 and 600);
alter table leagues drop constraint if exists leagues_auction_bid_seconds_check;
alter table leagues add constraint leagues_auction_bid_seconds_check check (auction_bid_seconds between 5 and 300);

alter table draft_picks add column if not exists price int;

-- the draft type cannot change while a draft is running
create or replace function draft_mode_guard() returns trigger language plpgsql as $$
begin
  if (new.draft_mode, new.auction_budget, new.auction_min_bid) is distinct from (old.draft_mode, old.auction_budget, old.auction_min_bid)
     and exists (select 1 from draft_state where league_id = new.id and status in ('in_progress', 'paused')) then
    raise exception 'The draft type and auction budget cannot change while a draft is running. Reset the draft first.';
  end if;
  return new;
end $$;
drop trigger if exists draft_mode_guard on leagues;
create trigger draft_mode_guard before update on leagues for each row execute function draft_mode_guard();

-- ---------- auction tables ----------
create table if not exists auction_state (
  league_id          uuid not null references leagues(id) on delete cascade,
  season             int  not null,
  nominating_team_id uuid references teams(id),
  nominee_player_id  text references players(id),
  current_bid        int,
  bidder_team_id     uuid references teams(id),
  bid_ends_at        timestamptz,
  nomination_ends_at timestamptz,
  paused_remaining   numeric,
  updated_at         timestamptz not null default now(),
  primary key (league_id, season)
);
create table if not exists auction_bids (
  id         uuid primary key default gen_random_uuid(),
  league_id  uuid not null references leagues(id) on delete cascade,
  season     int  not null,
  player_id  text not null references players(id),
  team_id    uuid not null references teams(id),
  amount     int  not null,
  created_at timestamptz not null default now()
);
create index if not exists auction_bids_idx on auction_bids (league_id, season, created_at);
alter table auction_state enable row level security;
alter table auction_bids  enable row level security;
drop policy if exists auction_state_read on auction_state;
create policy auction_state_read on auction_state for select to authenticated using (is_league_member(league_id));
drop policy if exists auction_bids_read on auction_bids;
create policy auction_bids_read on auction_bids for select to authenticated using (is_league_member(league_id));
grant select on auction_state, auction_bids to authenticated;
grant all on auction_state, auction_bids to service_role;
alter table auction_state replica identity full;
do $$ begin
  alter publication supabase_realtime add table auction_state;
exception when duplicate_object then null; when undefined_object then null; end $$;

-- ---------- budget helpers ----------
create or replace function auction_open_slots(p_league uuid, p_season int, p_team uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from draft_picks
   where league_id = p_league and season = p_season and team_id = p_team
     and not is_keeper and player_id is null and overall is not null
$$;
create or replace function auction_spent(p_league uuid, p_season int, p_team uuid) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(price), 0)::int from draft_picks
   where league_id = p_league and season = p_season and team_id = p_team and player_id is not null and price is not null
$$;
-- the most a team can bid: its budget left, minus the minimum bid for every other empty roster spot
create or replace function auction_max_bid(p_league uuid, p_season int, p_team uuid) returns int
language plpgsql stable security definer set search_path = public as $$
declare v_slots int; v_b int; v_min int;
begin
  select auction_budget, auction_min_bid into v_b, v_min from leagues where id = p_league;
  v_slots := auction_open_slots(p_league, p_season, p_team);
  if v_slots = 0 then return 0; end if;
  return greatest(0, v_b - auction_spent(p_league, p_season, p_team) - (v_slots - 1) * v_min);
end $$;

create or replace function auction_budgets(p_league uuid, p_season int)
returns table (team_id uuid, budget int, spent int, open_slots int, max_bid int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_league_member(p_league) then raise exception 'Not a member of this league'; end if;
  return query
    select t.id, l.auction_budget, auction_spent(p_league, p_season, t.id),
           auction_open_slots(p_league, p_season, t.id), auction_max_bid(p_league, p_season, t.id)
      from teams t join leagues l on l.id = t.league_id
     where t.league_id = p_league
     order by t.name;
end $$;

-- the next team to nominate after p_after (null = the first team), skipping teams with a full roster
create or replace function auction_next_nominator(p_league uuid, p_season int, p_after uuid) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v_pos int; v_n int; v_t uuid; i int;
begin
  select count(*) into v_n from draft_order where league_id = p_league and season = p_season;
  if v_n = 0 then return null; end if;
  select position into v_pos from draft_order where league_id = p_league and season = p_season and team_id = p_after;
  v_pos := coalesce(v_pos, 0);
  for i in 1 .. v_n loop
    select team_id into v_t from draft_order
     where league_id = p_league and season = p_season and position = ((v_pos + i - 1) % v_n) + 1;
    if v_t is not null and auction_open_slots(p_league, p_season, v_t) > 0 then return v_t; end if;
  end loop;
  return null;
end $$;

-- ---------- draft pick trigger: do not log automatic or imported picks as commissioner actions ----------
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

    if auth.uid() is not null and is_commissioner(new.league_id) and not owns_team(new.team_id)
       and coalesce(current_setting('app.skip_draft_log', true), '') <> '1' then
      select full_name into v_pname from players where id = new.player_id;
      select name into v_tname from teams where id = new.team_id;
      perform log_commissioner(new.league_id, 'draft_pick', jsonb_build_object(
        'round', new.round, 'overall', new.overall, 'player', v_pname, 'team', v_tname));
    end if;
  end if;
  return new;
end $$;

-- ---------- dynasty: an auction win is the salary ----------
create or replace function dynasty_on_add() returns trigger
language plpgsql security definer set search_path = public as $$
declare l leagues; v_sal int;
begin
  if not new.active then return new; end if;
  select * into l from leagues where id = new.league_id;
  if not l.dynasty_enabled then return new; end if;
  if new.acquired_via = 'draft' then
    select dp.price into v_sal from draft_picks dp
     where dp.league_id = new.league_id and dp.player_id = new.player_id and dp.team_id = new.team_id and dp.price is not null
     order by dp.created_at desc limit 1;
    if v_sal is null then
      v_sal := dynasty_slot_salary(l.dynasty_cap, new.draft_round, l.current_season <= l.dynasty_start_season);
    end if;
  elsif new.acquired_via = 'waiver' then
    select greatest(amount, 1) into v_sal from waiver_bids
     where team_id = new.team_id and player_id = new.player_id and status = 'pending' order by created_at desc limit 1;
  end if;
  insert into dynasty_contracts (league_id, player_id, salary, end_season)
  values (new.league_id, new.player_id, coalesce(v_sal, 1), l.current_season)
  on conflict (league_id, player_id) do update
    set salary = excluded.salary, end_season = excluded.end_season, years_chosen = false,
        signed_at = now(), next_salary = null, next_end = null;
  if (new.acquired_via = 'waiver' or (new.acquired_via = 'free_agent' and (auth.uid() is null or owns_team(new.team_id))))
     and dynasty_used(new.team_id, l.current_season) > l.dynasty_cap then
    raise exception 'Not enough salary cap space (cap %)', l.dynasty_cap;
  end if;
  return new;
end $$;

-- ---------- start, pick, auto-pick, undo, reset: aware of the draft type ----------
create or replace function start_draft(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
declare l leagues;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can start the draft'; end if;
  if not exists (select 1 from draft_picks where league_id = p_league and season = p_season and overall is not null) then
    raise exception 'Build the draft board first (Commissioner tools, Draft order)';
  end if;
  if exists (select 1 from draft_state where league_id = p_league and season = p_season and status = 'complete') then
    raise exception 'This draft is already complete';
  end if;
  select * into l from leagues where id = p_league;
  if l.draft_mode = 'auction' and l.auction_budget < l.draft_rounds * l.auction_min_bid then
    raise exception 'The auction budget has to cover every roster spot at the minimum bid (% spots x %)', l.draft_rounds, l.auction_min_bid;
  end if;

  insert into draft_state (league_id, season, status, pick_started_at)
  values (p_league, p_season, 'in_progress', now())
  on conflict (league_id, season)
  do update set status = 'in_progress', pick_started_at = now(), paused_remaining = null, updated_at = now();

  if l.draft_mode = 'auction' then
    insert into auction_state (league_id, season, nominating_team_id, nomination_ends_at)
    values (p_league, p_season, auction_next_nominator(p_league, p_season, null),
            case when l.auction_nomination_seconds > 0 then clock_timestamp() + make_interval(secs => l.auction_nomination_seconds) end)
    on conflict (league_id, season) do update
      set nominating_team_id = excluded.nominating_team_id, nominee_player_id = null, current_bid = null,
          bidder_team_id = null, bid_ends_at = null, nomination_ends_at = excluded.nomination_ends_at,
          paused_remaining = null, updated_at = now();
  end if;
  perform log_commissioner(p_league, 'draft_started', jsonb_build_object('season', p_season));
end $$;

create or replace function make_pick(p_league uuid, p_season int, p_player text) returns void
language plpgsql security definer set search_path = public as $$
declare v_state draft_state; v_cp draft_picks; v_mode text;
begin
  select draft_mode into v_mode from leagues where id = p_league;
  if v_mode = 'auction' then raise exception 'This is an auction draft. Nominate a player and bid on him.'; end if;
  if v_mode = 'offline' and not is_commissioner(p_league) then
    raise exception 'This draft is run offline. The commissioner enters the picks.';
  end if;

  select * into v_state from draft_state
   where league_id = p_league and season = p_season for update;
  if not found or v_state.status <> 'in_progress' then raise exception 'The draft is not in progress'; end if;

  select * into v_cp from draft_picks
   where league_id = p_league and season = p_season and not is_keeper
     and player_id is null and overall is not null
   order by overall limit 1;
  if not found then raise exception 'There are no picks left in this draft'; end if;

  if not (owns_team(v_cp.team_id) or is_commissioner(p_league)) then
    raise exception 'It is not your turn to pick';
  end if;
  perform draft_do_pick(p_league, p_season, p_player);
end $$;

create or replace function auto_pick_now(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can do that'; end if;
  if (select draft_mode from leagues where id = p_league) <> 'live' then
    raise exception 'Auto-pick only applies to a live draft';
  end if;
  if not exists (select 1 from draft_state where league_id = p_league and season = p_season and status = 'in_progress') then
    raise exception 'The draft is not in progress';
  end if;
  perform draft_auto_pick(p_league, p_season);
end $$;

create or replace function undo_last_pick(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_mode text;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can undo a pick'; end if;
  select draft_mode into v_mode from leagues where id = p_league;
  if v_mode = 'auction' and exists (select 1 from auction_state where league_id = p_league and season = p_season and nominee_player_id is not null) then
    raise exception 'Finish or cancel the player on the block before undoing a pick';
  end if;
  -- in an auction the most recent win is the highest-priced slot filled last; use the newest bid record
  if v_mode = 'auction' then
    select dp.id into v_id from draft_picks dp
      join auction_bids b on b.league_id = dp.league_id and b.season = dp.season and b.player_id = dp.player_id
     where dp.league_id = p_league and dp.season = p_season and not dp.is_keeper and dp.player_id is not null
     order by b.created_at desc limit 1;
  else
    select id into v_id from draft_picks
     where league_id = p_league and season = p_season and not is_keeper and player_id is not null
     order by overall desc limit 1;
  end if;
  if v_id is null then raise exception 'There is no pick to undo'; end if;
  update draft_picks set player_id = null, price = null where id = v_id;
  update draft_state set status = case when status = 'complete' then 'in_progress' else status end,
         pick_started_at = now(), updated_at = now()
   where league_id = p_league and season = p_season;
  if v_mode = 'auction' then
    update auction_state
       set nominating_team_id = coalesce(nominating_team_id, auction_next_nominator(p_league, p_season, null)),
           nomination_ends_at = case when (select auction_nomination_seconds from leagues where id = p_league) > 0
                                     then clock_timestamp() + make_interval(secs => (select auction_nomination_seconds from leagues where id = p_league)) end,
           updated_at = now()
     where league_id = p_league and season = p_season and nominee_player_id is null;
  end if;
  perform log_commissioner(p_league, 'draft_pick_undone', jsonb_build_object('season', p_season));
end $$;

create or replace function reset_draft(p_league uuid, p_season int) returns int
language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can reset the draft'; end if;
  update draft_picks set player_id = null, price = null
   where league_id = p_league and season = p_season and not is_keeper and player_id is not null;
  get diagnostics v_n = row_count;
  delete from draft_queue where league_id = p_league and season = p_season;
  delete from auction_state where league_id = p_league and season = p_season;
  delete from auction_bids where league_id = p_league and season = p_season;
  update draft_state
     set status = 'not_started', pick_started_at = null, paused_remaining = null, updated_at = now()
   where league_id = p_league and season = p_season;
  perform log_commissioner(p_league, 'draft_reset', jsonb_build_object('season', p_season, 'picks_cleared', v_n));
  return v_n;
end $$;

-- ---------- offline draft: record picks in order from pasted names ----------
create or replace function import_offline_draft(p_league uuid, p_season int, p_names text[]) returns jsonb
language plpgsql security definer set search_path = public as $$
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
     where lower(full_name) = lower(v_name) and position in ('QB','RB','WR','TE','K','DEF');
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
end $$;

-- ---------- auction: nominate, bid, settle ----------
create or replace function auction_settle(p_league uuid, p_season int) returns boolean
language plpgsql security definer set search_path = public as $$
declare s auction_state; l leagues; v_slot uuid; v_next uuid;
begin
  select * into s from auction_state where league_id = p_league and season = p_season for update;
  if not found or s.nominee_player_id is null or s.bid_ends_at is null or s.bid_ends_at > clock_timestamp() then return false; end if;
  if not exists (select 1 from draft_state where league_id = p_league and season = p_season and status = 'in_progress') then return false; end if;
  select * into l from leagues where id = p_league;

  select id into v_slot from draft_picks
   where league_id = p_league and season = p_season and team_id = s.bidder_team_id
     and not is_keeper and player_id is null and overall is not null
   order by overall limit 1 for update;
  if v_slot is not null then
    perform set_config('app.skip_draft_log', '1', true);
    update draft_picks set player_id = s.nominee_player_id, price = s.current_bid where id = v_slot;
  end if;

  v_next := auction_next_nominator(p_league, p_season, s.nominating_team_id);
  if v_next is null then
    update auction_state set nominating_team_id = null, nominee_player_id = null, current_bid = null, bidder_team_id = null,
           bid_ends_at = null, nomination_ends_at = null, updated_at = now()
     where league_id = p_league and season = p_season;
    update draft_state set status = 'complete', updated_at = now() where league_id = p_league and season = p_season;
  else
    update auction_state set nominating_team_id = v_next, nominee_player_id = null, current_bid = null, bidder_team_id = null,
           bid_ends_at = null,
           nomination_ends_at = case when l.auction_nomination_seconds > 0 then clock_timestamp() + make_interval(secs => l.auction_nomination_seconds) end,
           updated_at = now()
     where league_id = p_league and season = p_season;
    update draft_state set updated_at = now(), pick_started_at = now() where league_id = p_league and season = p_season;
  end if;
  return true;
end $$;

create or replace function auction_nominate(p_league uuid, p_season int, p_player text, p_amount int default null) returns void
language plpgsql security definer set search_path = public as $$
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

  if not exists (select 1 from players where id = p_player and position in ('QB','RB','WR','TE','K','DEF')) then
    raise exception 'Unknown player';
  end if;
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
end $$;

create or replace function auction_bid(p_league uuid, p_season int, p_amount int, p_team uuid default null) returns void
language plpgsql security definer set search_path = public as $$
declare s auction_state; l leagues; v_team uuid; v_max int;
begin
  perform auction_settle(p_league, p_season);
  select * into s from auction_state where league_id = p_league and season = p_season for update;
  if not found or s.nominee_player_id is null then raise exception 'No player is up for bid right now'; end if;
  if not exists (select 1 from draft_state where league_id = p_league and season = p_season and status = 'in_progress') then
    raise exception 'The draft is not in progress';
  end if;
  select * into l from leagues where id = p_league;
  v_team := coalesce(p_team, (select id from teams where league_id = p_league and owner_id = auth.uid()));
  if v_team is null then raise exception 'You do not have a team in this league'; end if;
  if not (owns_team(v_team) or is_commissioner(p_league)) then raise exception 'You can only bid for your own team'; end if;
  if s.bidder_team_id = v_team then raise exception 'You already have the high bid'; end if;
  if p_amount is null or p_amount <= s.current_bid then raise exception 'Bid more than the current bid of %', s.current_bid; end if;
  v_max := auction_max_bid(p_league, p_season, v_team);
  if v_max < l.auction_min_bid then raise exception 'This team has no open roster spot or budget left'; end if;
  if p_amount > v_max then raise exception 'The most this team can bid is %', v_max; end if;

  update auction_state
     set current_bid = p_amount, bidder_team_id = v_team,
         bid_ends_at = clock_timestamp() + make_interval(secs => l.auction_bid_seconds), updated_at = now()
   where league_id = p_league and season = p_season;
  insert into auction_bids (league_id, season, player_id, team_id, amount)
  values (p_league, p_season, s.nominee_player_id, v_team, p_amount);
end $$;

-- nobody nominated in time: put up the best available player for the team whose turn it is, at the minimum bid
create or replace function auction_auto_nominate(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
declare s auction_state; l leagues; v_pid text; v_slots int;
begin
  select * into s from auction_state where league_id = p_league and season = p_season for update;
  if not found or s.nominee_player_id is not null or s.nominating_team_id is null then return; end if;
  select * into l from leagues where id = p_league;
  v_slots := auction_open_slots(p_league, p_season, s.nominating_team_id);
  select p.id into v_pid from players p
   where p.position in ('QB','RB','WR','TE','K','DEF')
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
end $$;

create or replace function auction_poll_internal(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
declare s auction_state;
begin
  perform auction_settle(p_league, p_season);
  select * into s from auction_state where league_id = p_league and season = p_season for update;
  if found and s.nominee_player_id is null and s.nomination_ends_at is not null and s.nomination_ends_at <= clock_timestamp()
     and exists (select 1 from draft_state where league_id = p_league and season = p_season and status = 'in_progress') then
    perform auction_auto_nominate(p_league, p_season);
  end if;
end $$;

-- called by the app whenever a clock reaches zero, so the result does not wait for the 10-second timer
create or replace function auction_poll(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_league_member(p_league) then raise exception 'Not a member of this league'; end if;
  perform auction_poll_internal(p_league, p_season);
end $$;

create or replace function auction_pause(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
declare s auction_state; v_rem numeric;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can pause the draft'; end if;
  select * into s from auction_state where league_id = p_league and season = p_season for update;
  if not found then raise exception 'The auction has not started'; end if;
  if not exists (select 1 from draft_state where league_id = p_league and season = p_season and status = 'in_progress') then
    raise exception 'The draft is not in progress';
  end if;
  v_rem := greatest(0, extract(epoch from coalesce(s.bid_ends_at, s.nomination_ends_at) - clock_timestamp()));
  update auction_state set paused_remaining = v_rem, bid_ends_at = null, nomination_ends_at = null, updated_at = now()
   where league_id = p_league and season = p_season;
  update draft_state set status = 'paused', updated_at = now() where league_id = p_league and season = p_season;
  perform log_commissioner(p_league, 'draft_paused', jsonb_build_object('season', p_season));
end $$;

create or replace function auction_resume(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
declare s auction_state; l leagues;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can resume the draft'; end if;
  select * into s from auction_state where league_id = p_league and season = p_season for update;
  if not found then raise exception 'The auction has not started'; end if;
  if not exists (select 1 from draft_state where league_id = p_league and season = p_season and status = 'paused') then
    raise exception 'The draft is not paused';
  end if;
  select * into l from leagues where id = p_league;
  if s.nominee_player_id is not null then
    update auction_state set bid_ends_at = clock_timestamp() + make_interval(secs => coalesce(paused_remaining, l.auction_bid_seconds)::double precision),
           paused_remaining = null, updated_at = now() where league_id = p_league and season = p_season;
  elsif l.auction_nomination_seconds > 0 then
    update auction_state set nomination_ends_at = clock_timestamp() + make_interval(secs => coalesce(paused_remaining, l.auction_nomination_seconds)::double precision),
           paused_remaining = null, updated_at = now() where league_id = p_league and season = p_season;
  else
    update auction_state set paused_remaining = null, updated_at = now() where league_id = p_league and season = p_season;
  end if;
  update draft_state set status = 'in_progress', updated_at = now() where league_id = p_league and season = p_season;
  perform log_commissioner(p_league, 'draft_resumed', jsonb_build_object('season', p_season));
end $$;

-- commissioner: take the player off the block without awarding him
create or replace function auction_cancel_nomination(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
declare l leagues;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can do that'; end if;
  select * into l from leagues where id = p_league;
  update auction_state
     set nominee_player_id = null, current_bid = null, bidder_team_id = null, bid_ends_at = null,
         nomination_ends_at = case when l.auction_nomination_seconds > 0 then clock_timestamp() + make_interval(secs => l.auction_nomination_seconds) end,
         updated_at = now()
   where league_id = p_league and season = p_season and nominee_player_id is not null;
  if not found then raise exception 'No player is up for bid'; end if;
  perform log_commissioner(p_league, 'auction_nomination_cancelled', jsonb_build_object('season', p_season));
end $$;

-- ---------- the 10-second timer: live auto-picks only for live drafts, and settle auction clocks ----------
create or replace function run_draft_autopicks() returns int
language plpgsql security definer set search_path = public as $$
declare r record; v_n int := 0;
begin
  for r in
    select ds.league_id, ds.season
      from draft_state ds join leagues l on l.id = ds.league_id
     where ds.status = 'in_progress' and l.draft_mode = 'live' and l.draft_pick_seconds > 0
       and ds.pick_started_at + make_interval(secs => l.draft_pick_seconds) < now()
       for update of ds skip locked
  loop
    begin
      perform draft_auto_pick(r.league_id, r.season);
      v_n := v_n + 1;
    exception when others then
      null;
    end;
  end loop;

  for r in
    select ds.league_id, ds.season
      from draft_state ds join leagues l on l.id = ds.league_id
     where ds.status = 'in_progress' and l.draft_mode = 'auction'
  loop
    begin
      perform auction_poll_internal(r.league_id, r.season);
      v_n := v_n + 1;
    exception when others then
      null;
    end;
  end loop;
  return v_n;
end $$;

-- ---------- permissions ----------
revoke all on function auction_settle(uuid, int), auction_auto_nominate(uuid, int), auction_poll_internal(uuid, int),
  auction_open_slots(uuid, int, uuid), auction_spent(uuid, int, uuid), auction_max_bid(uuid, int, uuid),
  auction_next_nominator(uuid, int, uuid), run_draft_autopicks() from public, anon, authenticated;
revoke all on function auction_nominate(uuid, int, text, int), auction_bid(uuid, int, int, uuid), auction_poll(uuid, int),
  auction_pause(uuid, int), auction_resume(uuid, int), auction_cancel_nomination(uuid, int), auction_budgets(uuid, int),
  import_offline_draft(uuid, int, text[]), start_draft(uuid, int), make_pick(uuid, int, text), auto_pick_now(uuid, int),
  undo_last_pick(uuid, int), reset_draft(uuid, int) from public, anon;
grant execute on function auction_nominate(uuid, int, text, int), auction_bid(uuid, int, int, uuid), auction_poll(uuid, int),
  auction_pause(uuid, int), auction_resume(uuid, int), auction_cancel_nomination(uuid, int), auction_budgets(uuid, int),
  import_offline_draft(uuid, int, text[]), start_draft(uuid, int), make_pick(uuid, int, text), auto_pick_now(uuid, int),
  undo_last_pick(uuid, int), reset_draft(uuid, int) to authenticated;

notify pgrst, 'reload schema';
