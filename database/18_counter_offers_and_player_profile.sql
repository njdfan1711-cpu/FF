-- =====================================================================
-- 18: Counter-offers on trades, and the player profile header (bye week, who owns him)
-- Run AFTER 17. Safe to run more than once.
-- =====================================================================

-- ---------- 1. Counter-offers ----------
alter table trades add column if not exists countered_from uuid references trades(id) on delete set null;

alter table trades drop constraint if exists trades_status_check;
alter table trades add constraint trades_status_check
  check (status in ('pending_partner', 'pending_commissioner', 'approved', 'declined', 'rejected', 'cancelled', 'expired', 'countered'));

-- The GM who received an offer answers it with a different one. The original is closed as "countered" and a new
-- offer goes back to the first GM (who can accept, decline or counter again). All the normal trade rules apply to the new
-- offer, and if it can't be sent the original stays open.
create or replace function counter_trade(p_trade uuid, p_items jsonb, p_note text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare t trades; v_new uuid;
begin
  select * into t from trades where id = p_trade and status = 'pending_partner' for update;
  if not found then raise exception 'That offer is no longer waiting for your answer'; end if;
  if not owns_team(t.partner_team_id) then raise exception 'Only the team that received the offer can counter it'; end if;

  update trades set status = 'countered', updated_at = now(), resolved_at = now() where id = p_trade;
  v_new := propose_trade(t.partner_team_id, t.proposer_team_id, p_items, p_note);
  update trades set countered_from = p_trade where id = v_new;
  return v_new;
end $$;
revoke all on function counter_trade(uuid, jsonb, text) from public, anon;
grant execute on function counter_trade(uuid, jsonb, text) to authenticated;

-- ---------- 2. Player profile header ----------
-- ESPN's own comment on a player's injury (often includes how he practiced); filled in by the injury refresh
alter table players add column if not exists injury_comment text;

-- Short-lived copy of the player news/notes pulled from ESPN, so opening a player doesn't hit ESPN every time.
-- Only the server reads and writes it (no policies on purpose).
create table if not exists player_info_cache (
  player_id  text primary key,
  fetched_at timestamptz not null default now(),
  data       jsonb not null
);
alter table player_info_cache enable row level security;

-- One row: who he is, his bye week, and whether he is a free agent or on which team (and GM).
create or replace function player_profile(p_league uuid, p_player text)
returns table (full_name text, "position" text, nfl_team text, bye_week int, locked boolean,
               owner_team_id uuid, owner_team_name text, owner_name text,
               injury_status text, injury_note text, injury_comment text)
language sql stable security definer set search_path = public as $$
  select p.full_name, p.position, p.nfl_team,
         case when p.nfl_team is null then null else
           (select min(w) from generate_series(1, 18) w
             where exists (select 1 from nfl_games x where x.season = l.current_season and x.season_type = 2 and x.week = w)
               and not exists (select 1 from nfl_games g where g.season = l.current_season and g.season_type = 2
                                  and g.week = w and p.nfl_team in (g.home_abbr, g.away_abbr)))
         end,
         player_locked(p.id, l.current_season),
         t.id, t.name, pr.display_name,
         p.injury_status, p.injury_note, p.injury_comment
    from players p
    join leagues l on l.id = p_league
    left join roster_entries re on re.league_id = p_league and re.player_id = p.id and re.active
    left join teams t on t.id = re.team_id
    left join profiles pr on pr.id = t.owner_id
   where p.id = p_player and is_league_member(p_league)
   limit 1
$$;
revoke all on function player_profile(uuid, text) from public, anon;
grant execute on function player_profile(uuid, text) to authenticated;

notify pgrst, 'reload schema';
