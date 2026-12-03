-- =====================================================================
-- 06: Commissioner can change a pick that was already made (wrong player chosen by mistake)
-- Run AFTER 04. Safe to run more than once.
-- =====================================================================
create or replace function change_pick(p_league uuid, p_season int, p_pick uuid, p_player text) returns void
language plpgsql security definer set search_path = public as $$
declare v_pick draft_picks; v_old text; v_new text; v_team text;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can change a pick'; end if;

  select * into v_pick from draft_picks
   where id = p_pick and league_id = p_league and season = p_season for update;
  if not found then raise exception 'That pick was not found'; end if;
  if v_pick.is_keeper then raise exception 'Keeper picks can''t be changed here. Edit them on the Team rosters screen.'; end if;
  if v_pick.player_id is null then raise exception 'That pick has not been made yet'; end if;
  if v_pick.player_id = p_player then raise exception 'That player is already the pick'; end if;

  if not exists (select 1 from players where id = p_player and position in ('QB','RB','WR','TE','K','DEF')) then
    raise exception 'Unknown player';
  end if;
  if exists (select 1 from roster_entries where league_id = p_league and player_id = p_player and active)
     or exists (select 1 from draft_picks where league_id = p_league and season = p_season and player_id = p_player) then
    raise exception 'That player has already been taken';
  end if;

  select full_name into v_old from players where id = v_pick.player_id;
  select full_name into v_new from players where id = p_player;
  select name into v_team from teams where id = v_pick.team_id;

  -- the draft-pick trigger swaps the roster entry (old player off the team, new player on)
  update draft_picks set player_id = p_player where id = v_pick.id;
  delete from draft_queue where league_id = p_league and season = p_season and player_id = p_player;

  perform log_commissioner(p_league, 'draft_pick_edited', jsonb_build_object(
    'round', v_pick.round, 'overall', v_pick.overall, 'team', v_team, 'from', v_old, 'to', v_new));
end $$;

revoke all on function change_pick(uuid, int, uuid, text) from public, anon;
grant execute on function change_pick(uuid, int, uuid, text) to authenticated;

notify pgrst, 'reload schema';
