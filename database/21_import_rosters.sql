-- =====================================================================
-- 21: Commissioner roster import (Commissioner tools, Import rosters).
-- Run AFTER 20. Safe to run more than once.
--
-- p_teams is a list like:
--   [{ "team_id": "<uuid>", "new_name": "optional new team name",
--      "players": [{ "player_id": "<id>", "draft_round": 4, "years_kept": 1 }, ...] }, ...]
--
-- p_replace = true : each listed team ends up with exactly the listed players (anyone else on it is dropped).
--                    Players already on the team keep their draft round and keeper history unless the file gives new values.
-- p_replace = false: the listed players are added to the team's current roster.
-- A player who is already on a different team that isn't being replaced is skipped and reported, never moved silently.
-- Returns a summary with the skipped rows and the reason for each.
-- =====================================================================
create or replace function import_rosters(p_league uuid, p_teams jsonb, p_replace boolean default true) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t jsonb; pl jsonb;
  v_team uuid; v_pid text; v_round int; v_kept int;
  v_added int := 0; v_updated int := 0; v_dropped int := 0; v_renamed int := 0; v_teams int := 0; v_n int;
  v_skipped jsonb := '[]'::jsonb;
  v_seen text[] := '{}';
  v_imported uuid[] := '{}';
  v_pname text; v_tname text; v_name text;
  v_re roster_entries;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can import rosters'; end if;
  if jsonb_typeof(p_teams) is distinct from 'array' then raise exception 'Nothing to import'; end if;
  perform set_config('app.skip_log', '1', true);   -- one summary line in the activity log instead of one per player

  -- every team must belong to this league, and no team may appear twice
  for t in select * from jsonb_array_elements(p_teams) loop
    v_team := (t ->> 'team_id')::uuid;
    if team_league(v_team) is distinct from p_league then raise exception 'A team in this file is not in this league'; end if;
    if v_team = any (v_imported) then raise exception 'The same team appears twice in this import'; end if;
    v_imported := v_imported || v_team;
  end loop;

  -- 1. renames, and (when replacing) drop everyone who is not in that team's list
  for t in select * from jsonb_array_elements(p_teams) loop
    v_team := (t ->> 'team_id')::uuid;
    v_teams := v_teams + 1;
    v_name := left(btrim(coalesce(t ->> 'new_name', '')), 60);
    if v_name <> '' and v_name is distinct from (select name from teams where id = v_team) then
      update teams set name = v_name where id = v_team;
      v_renamed := v_renamed + 1;
    end if;

    if p_replace then
      update roster_entries re set active = false
       where re.team_id = v_team and re.active
         and not exists (select 1 from jsonb_array_elements(coalesce(t -> 'players', '[]'::jsonb)) x where x ->> 'player_id' = re.player_id);
      get diagnostics v_n = row_count;
      v_dropped := v_dropped + v_n;
    end if;
  end loop;

  -- 2. add or update the listed players
  for t in select * from jsonb_array_elements(p_teams) loop
    v_team := (t ->> 'team_id')::uuid;
    select name into v_tname from teams where id = v_team;
    for pl in select * from jsonb_array_elements(coalesce(t -> 'players', '[]'::jsonb)) loop
      v_pid := pl ->> 'player_id';
      select full_name into v_pname from players where id = v_pid;
      if not found then
        v_skipped := v_skipped || jsonb_build_object('team', v_tname, 'player', v_pid, 'reason', 'Unknown player'); continue;
      end if;
      if v_pid = any (v_seen) then
        v_skipped := v_skipped || jsonb_build_object('team', v_tname, 'player', v_pname, 'reason', 'Listed more than once in the file'); continue;
      end if;
      v_seen := v_seen || v_pid;

      v_round := nullif(pl ->> 'draft_round', '')::int;
      if v_round is not null and (v_round < 1 or v_round > 99) then v_round := null; end if;
      v_kept := nullif(pl ->> 'years_kept', '')::int;
      if v_kept is not null and (v_kept < 0 or v_kept > 20) then v_kept := null; end if;

      select * into v_re from roster_entries where league_id = p_league and player_id = v_pid and active;
      if found then
        if v_re.team_id = v_team then
          update roster_entries set draft_round = coalesce(v_round, draft_round), years_kept = coalesce(v_kept, years_kept) where id = v_re.id;
          v_updated := v_updated + 1;
        else
          select name into v_name from teams where id = v_re.team_id;
          v_skipped := v_skipped || jsonb_build_object('team', v_tname, 'player', v_pname, 'reason', 'Already on ' || v_name);
        end if;
      else
        insert into roster_entries (league_id, team_id, player_id, acquired_via, draft_round, years_kept)
        values (p_league, v_team, v_pid, case when v_round is not null then 'draft' else 'free_agent' end, v_round, coalesce(v_kept, 0));
        v_added := v_added + 1;
      end if;
    end loop;
  end loop;

  -- 3. clean up lineups: players no longer on a replaced team come out of games that haven't started
  if p_replace then
    foreach v_team in array v_imported loop
      delete from lineups lu
       where lu.team_id = v_team
         and not exists (select 1 from roster_entries re where re.team_id = lu.team_id and re.player_id = lu.player_id and re.active)
         and coalesce(player_game_kickoff(lu.player_id, lu.season, lu.week), 'infinity') > now();
    end loop;
  end if;

  perform log_commissioner(p_league, 'roster_import', jsonb_build_object(
    'teams', v_teams, 'added', v_added, 'updated', v_updated, 'dropped', v_dropped, 'renamed', v_renamed,
    'skipped', jsonb_array_length(v_skipped), 'replace', p_replace));

  return jsonb_build_object('teams', v_teams, 'added', v_added, 'updated', v_updated, 'dropped', v_dropped,
                            'renamed', v_renamed, 'skipped', v_skipped);
end $$;
revoke all on function import_rosters(uuid, jsonb, boolean) from public, anon;
grant execute on function import_rosters(uuid, jsonb, boolean) to authenticated;

notify pgrst, 'reload schema';
