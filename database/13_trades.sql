-- =====================================================================
-- 13: Trades (players and draft picks), commissioner approval, roster and pick limits
-- Run AFTER 12. Safe to run more than once.
--
-- Flow: GM proposes -> the other GM accepts -> the commissioner approves -> the trade happens.
-- Nothing moves until the commissioner approves. Rules checked at every step:
--   * after the trade, neither team may be over the roster limit (the total of all lineup slots)
--   * after the trade, neither team may hold more than "max picks per team" draft picks for the upcoming draft
--   * a player can't be traded while locked (his game has kicked off, until Tuesday 12:00 AM Eastern)
--   * only picks that haven't been used yet can be traded (not a keeper's slot, not a made pick)
-- =====================================================================
alter table leagues add column if not exists max_picks_per_team int not null default 16 check (max_picks_per_team >= 1);

alter table draft_picks add column if not exists original_team_id uuid references teams(id);

-- one row per pick that has changed hands; no row = the original team still owns it
create table if not exists pick_ownership (
  league_id        uuid not null references leagues(id) on delete cascade,
  season           int  not null,            -- the draft season
  round            int  not null,
  original_team_id uuid not null references teams(id) on delete cascade,
  owner_team_id    uuid not null references teams(id) on delete cascade,
  primary key (league_id, season, round, original_team_id)
);

create table if not exists trades (
  id               uuid primary key default gen_random_uuid(),
  league_id        uuid not null references leagues(id) on delete cascade,
  season           int  not null,
  proposer_team_id uuid not null references teams(id) on delete cascade,
  partner_team_id  uuid not null references teams(id) on delete cascade,
  status           text not null default 'pending_partner'
                   check (status in ('pending_partner', 'pending_commissioner', 'approved', 'declined', 'rejected', 'cancelled')),
  note             text,
  commissioner_note text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  resolved_at      timestamptz
);
create table if not exists trade_items (
  id                    uuid primary key default gen_random_uuid(),
  trade_id              uuid not null references trades(id) on delete cascade,
  from_team_id          uuid not null references teams(id) on delete cascade,
  to_team_id            uuid not null references teams(id) on delete cascade,
  kind                  text not null check (kind in ('player', 'pick')),
  player_id             text references players(id),
  pick_season           int,
  pick_round            int,
  pick_original_team_id uuid references teams(id)
);

alter table pick_ownership enable row level security;
alter table trades         enable row level security;
alter table trade_items    enable row level security;
drop policy if exists pick_ownership_read on pick_ownership;
drop policy if exists trades_read         on trades;
drop policy if exists trade_items_read    on trade_items;
create policy pick_ownership_read on pick_ownership for select to authenticated using (is_league_member(league_id));
create policy trades_read         on trades         for select to authenticated using (is_league_member(league_id));
create policy trade_items_read    on trade_items    for select to authenticated
  using (exists (select 1 from trades t where t.id = trade_id and is_league_member(t.league_id)));
grant select on pick_ownership, trades, trade_items to authenticated;
grant all on pick_ownership, trades, trade_items to service_role;

-- The draft year whose picks can be traded: this season's draft until it is complete, then next season's
create or replace function upcoming_draft_season(p_league uuid) returns int
language sql stable security definer set search_path = public as $$
  select case when coalesce((select ds.status from draft_state ds
                              where ds.league_id = l.id and ds.season = l.current_season), 'not_started') = 'complete'
              then l.current_season + 1 else l.current_season end
    from leagues l where l.id = p_league
$$;
grant execute on function upcoming_draft_season(uuid) to authenticated;

-- How many picks a team holds for that draft right now
create or replace function picks_held(p_league uuid, p_season int, p_team uuid) returns int
language sql stable security definer set search_path = public as $$
  select (l.draft_rounds
          - (select count(*) from pick_ownership po where po.league_id = p_league and po.season = p_season
                and po.original_team_id = p_team and po.owner_team_id <> p_team)
          + (select count(*) from pick_ownership po where po.league_id = p_league and po.season = p_season
                and po.owner_team_id = p_team and po.original_team_id <> p_team))::int
    from leagues l where l.id = p_league
$$;
grant execute on function picks_held(uuid, int, uuid) to authenticated;

-- Raises a plain-English error if this trade can't happen as written
create or replace function trade_check(p_trade uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  t trades; i trade_items; v_cs int; v_ds int; v_owner uuid; v_team uuid;
  v_limit int; v_max int; v_rounds int; v_name text; v_in int; v_out int;
begin
  select * into t from trades where id = p_trade;
  if not found then raise exception 'Trade not found'; end if;
  select current_season, draft_rounds, max_picks_per_team into v_cs, v_rounds, v_max from leagues where id = t.league_id;
  v_ds := upcoming_draft_season(t.league_id);
  v_limit := roster_limit(t.league_id);

  if t.proposer_team_id = t.partner_team_id then raise exception 'Pick another team to trade with'; end if;
  if not exists (select 1 from trade_items where trade_id = p_trade) then raise exception 'Add at least one player or pick to the trade'; end if;

  for i in select * from trade_items where trade_id = p_trade loop
    select name into v_name from teams where id = i.from_team_id;
    if i.kind = 'player' then
      if not exists (select 1 from roster_entries where team_id = i.from_team_id and player_id = i.player_id and active) then
        raise exception '% no longer has % on the roster', v_name, (select full_name from players where id = i.player_id);
      end if;
      if player_locked(i.player_id, v_cs) then
        raise exception '% is locked until Tuesday at midnight and can''t be traded right now', (select full_name from players where id = i.player_id);
      end if;
    else
      if i.pick_season <> v_ds then raise exception 'Only picks for the % draft can be traded', v_ds; end if;
      if i.pick_round < 1 or i.pick_round > v_rounds then raise exception 'There is no round % pick', i.pick_round; end if;
      v_owner := coalesce((select owner_team_id from pick_ownership
                            where league_id = t.league_id and season = i.pick_season and round = i.pick_round
                              and original_team_id = i.pick_original_team_id), i.pick_original_team_id);
      if v_owner <> i.from_team_id then raise exception '% does not own that round % pick', v_name, i.pick_round; end if;
      if exists (select 1 from draft_picks dp where dp.league_id = t.league_id and dp.season = i.pick_season
                  and dp.round = i.pick_round and dp.is_keeper and dp.team_id = i.pick_original_team_id) then
        raise exception 'The round % pick is being used for a keeper and can''t be traded', i.pick_round;
      end if;
      if exists (select 1 from draft_picks dp where dp.league_id = t.league_id and dp.season = i.pick_season
                  and dp.round = i.pick_round and coalesce(dp.original_team_id, dp.team_id) = i.pick_original_team_id
                  and not dp.is_keeper and dp.player_id is not null) then
        raise exception 'That round % pick has already been used', i.pick_round;
      end if;
    end if;
  end loop;

  for v_team in select unnest(array[t.proposer_team_id, t.partner_team_id]) loop
    select name into v_name from teams where id = v_team;
    select count(*) filter (where to_team_id = v_team and kind = 'player'),
           count(*) filter (where from_team_id = v_team and kind = 'player') into v_in, v_out
      from trade_items where trade_id = p_trade;
    if roster_count(v_team) + v_in - v_out > v_limit then
      raise exception 'This trade would put % over the roster limit of % players (they would have %). Trade evenly or drop someone first.',
        v_name, v_limit, roster_count(v_team) + v_in - v_out;
    end if;
    select count(*) filter (where to_team_id = v_team and kind = 'pick'),
           count(*) filter (where from_team_id = v_team and kind = 'pick') into v_in, v_out
      from trade_items where trade_id = p_trade;
    if picks_held(t.league_id, v_ds, v_team) + v_in - v_out > v_max then
      raise exception 'This trade would give % more than % draft picks for % (they would have %).',
        v_name, v_max, v_ds, picks_held(t.league_id, v_ds, v_team) + v_in - v_out;
    end if;
  end loop;
end $$;

-- p_items: [{"from": "<team id>", "kind": "player", "player_id": "123"},
--           {"from": "<team id>", "kind": "pick", "round": 4, "original": "<team id that started with the pick>"}]
create or replace function propose_trade(p_proposer uuid, p_partner uuid, p_items jsonb, p_note text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_league uuid; v_id uuid; it jsonb; v_from uuid; v_to uuid; v_ds int; v_cs int;
begin
  v_league := team_league(p_proposer);
  if not owns_team(p_proposer) then raise exception 'You can only propose trades for your own team'; end if;
  if team_league(p_partner) is distinct from v_league then raise exception 'That team is not in your league'; end if;
  select current_season into v_cs from leagues where id = v_league;
  v_ds := upcoming_draft_season(v_league);

  insert into trades (league_id, season, proposer_team_id, partner_team_id, note)
  values (v_league, v_cs, p_proposer, p_partner, nullif(btrim(coalesce(p_note, '')), '')) returning id into v_id;

  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_from := (it ->> 'from')::uuid;
    if v_from not in (p_proposer, p_partner) then raise exception 'Every item has to come from one of the two teams'; end if;
    v_to := case when v_from = p_proposer then p_partner else p_proposer end;
    if it ->> 'kind' = 'player' then
      insert into trade_items (trade_id, from_team_id, to_team_id, kind, player_id)
      values (v_id, v_from, v_to, 'player', it ->> 'player_id');
    elsif it ->> 'kind' = 'pick' then
      insert into trade_items (trade_id, from_team_id, to_team_id, kind, pick_season, pick_round, pick_original_team_id)
      values (v_id, v_from, v_to, 'pick', v_ds, (it ->> 'round')::int, (it ->> 'original')::uuid);
    else
      raise exception 'Unknown trade item';
    end if;
  end loop;

  perform trade_check(v_id);       -- any problem rolls the whole proposal back
  return v_id;
end $$;

create or replace function respond_trade(p_trade uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = public as $$
declare t trades;
begin
  select * into t from trades where id = p_trade and status = 'pending_partner';
  if not found then raise exception 'That trade is not waiting for your answer'; end if;
  if not owns_team(t.partner_team_id) then raise exception 'Only the team that received the offer can answer it'; end if;
  if p_accept then
    perform trade_check(p_trade);
    update trades set status = 'pending_commissioner', updated_at = now() where id = p_trade;
  else
    update trades set status = 'declined', updated_at = now(), resolved_at = now() where id = p_trade;
  end if;
end $$;

create or replace function cancel_trade(p_trade uuid) returns void
language plpgsql security definer set search_path = public as $$
declare t trades;
begin
  select * into t from trades where id = p_trade and status in ('pending_partner', 'pending_commissioner');
  if not found then raise exception 'That trade is no longer open'; end if;
  if not (owns_team(t.proposer_team_id) or is_commissioner(t.league_id)) then raise exception 'Not allowed'; end if;
  update trades set status = 'cancelled', updated_at = now(), resolved_at = now() where id = p_trade;
end $$;

create or replace function decide_trade(p_trade uuid, p_approve boolean, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare t trades; i trade_items; v_cs int; v_ds int; v_week int; o trades; w int;
begin
  select * into t from trades where id = p_trade and status = 'pending_commissioner' for update;
  if not found then raise exception 'That trade is not waiting for the commissioner'; end if;
  if not is_commissioner(t.league_id) then raise exception 'Only the commissioner can approve trades'; end if;

  if not p_approve then
    update trades set status = 'rejected', commissioner_note = nullif(btrim(coalesce(p_note, '')), ''),
           updated_at = now(), resolved_at = now() where id = p_trade;
    return;
  end if;

  perform trade_check(p_trade);
  select current_season into v_cs from leagues where id = t.league_id;
  v_ds := upcoming_draft_season(t.league_id);
  v_week := current_nfl_week(v_cs);

  for i in select * from trade_items where trade_id = p_trade loop
    if i.kind = 'player' then
      update roster_entries set team_id = i.to_team_id
       where team_id = i.from_team_id and player_id = i.player_id and active;
      -- off the old team's lineups from this week on; onto the new team's bench where a lineup exists
      delete from lineups where team_id = i.from_team_id and player_id = i.player_id
         and season = v_cs and week >= v_week;
      insert into lineups (team_id, season, week, player_id, slot)
      select i.to_team_id, v_cs, x.week, i.player_id, 'BN'
        from (select distinct week from lineups where team_id = i.to_team_id and season = v_cs and week >= v_week) x
      on conflict do nothing;
    else
      if i.to_team_id = i.pick_original_team_id then
        delete from pick_ownership where league_id = t.league_id and season = i.pick_season
           and round = i.pick_round and original_team_id = i.pick_original_team_id;
      else
        insert into pick_ownership (league_id, season, round, original_team_id, owner_team_id)
        values (t.league_id, i.pick_season, i.pick_round, i.pick_original_team_id, i.to_team_id)
        on conflict (league_id, season, round, original_team_id) do update set owner_team_id = excluded.owner_team_id;
      end if;
      -- if the draft board is already built, move the pick on it too
      update draft_picks set team_id = i.to_team_id
       where league_id = t.league_id and season = i.pick_season and round = i.pick_round
         and coalesce(original_team_id, team_id) = i.pick_original_team_id
         and not is_keeper and player_id is null;
    end if;
  end loop;

  insert into transactions (league_id, season, team_id, kind, trade_id)
  values (t.league_id, v_cs, t.proposer_team_id, 'trade', t.id),
         (t.league_id, v_cs, t.partner_team_id,  'trade', t.id);

  update trades set status = 'approved', commissioner_note = nullif(btrim(coalesce(p_note, '')), ''),
         updated_at = now(), resolved_at = now() where id = p_trade;

  -- other open trades that used the same players/picks, or no longer fit the limits, are cancelled
  for o in select * from trades where league_id = t.league_id and id <> t.id
            and status in ('pending_partner', 'pending_commissioner') loop
    begin
      perform trade_check(o.id);
    exception when others then
      update trades set status = 'cancelled', updated_at = now(), resolved_at = now(),
             commissioner_note = 'Cancelled automatically: ' || sqlerrm where id = o.id;
    end;
  end loop;
end $$;

revoke all on function trade_check(uuid)                     from public, anon, authenticated;
revoke all on function propose_trade(uuid, uuid, jsonb, text) from public, anon;
revoke all on function respond_trade(uuid, boolean)          from public, anon;
revoke all on function cancel_trade(uuid)                    from public, anon;
revoke all on function decide_trade(uuid, boolean, text)     from public, anon;
grant execute on function propose_trade(uuid, uuid, jsonb, text), respond_trade(uuid, boolean),
                          cancel_trade(uuid), decide_trade(uuid, boolean, text) to authenticated;

-- the draft board builder now gives traded picks to their new owners
create or replace function generate_draft_board(p_league uuid, p_season int) returns int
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
        insert into draft_picks (league_id, season, round, pick_in_round, overall, team_id, original_team_id)
        values (p_league, p_season, r, i, v_overall,
                coalesce((select owner_team_id from pick_ownership
                           where league_id = p_league and season = p_season and round = r and original_team_id = v_team), v_team),
                v_team);
      end if;
    end loop;
  end loop;

  perform log_commissioner(p_league, 'draft_board_built', jsonb_build_object('season', p_season));
  return v_n * v_l.draft_rounds;
end $$;

notify pgrst, 'reload schema';
