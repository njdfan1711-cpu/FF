-- =====================================================================
-- 07: Draft clock fixes + "End and reset draft"
-- Run AFTER 04 and 06. Safe to run more than once.
--  * server_time(): every screen now measures how far its own clock is from the server's,
--    so everyone sees the same countdown (a phone or laptop clock that is a few seconds off no
--    longer shifts the timer).
--  * the paused time left is kept to the fraction of a second, so pause and resume are exact.
--  * reset_draft(): clears every pick that was made and puts the draft back to "not started".
-- =====================================================================
create or replace function server_time() returns timestamptz
language sql stable as $$ select clock_timestamp() $$;
grant execute on function server_time() to authenticated;

alter table draft_state alter column paused_remaining type numeric using paused_remaining;

create or replace function pause_draft(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
declare v_secs int;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can pause the draft'; end if;
  select draft_pick_seconds into v_secs from leagues where id = p_league;
  update draft_state
     set status = 'paused', updated_at = now(),
         paused_remaining = greatest(0, v_secs - extract(epoch from clock_timestamp() - pick_started_at))
   where league_id = p_league and season = p_season and status = 'in_progress';
  if not found then raise exception 'The draft is not in progress'; end if;
  perform log_commissioner(p_league, 'draft_paused', jsonb_build_object('season', p_season));
end $$;

create or replace function resume_draft(p_league uuid, p_season int) returns void
language plpgsql security definer set search_path = public as $$
declare v_secs int;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can resume the draft'; end if;
  select draft_pick_seconds into v_secs from leagues where id = p_league;
  update draft_state
     set status = 'in_progress', updated_at = now(),
         pick_started_at = clock_timestamp() - make_interval(secs => greatest(0, v_secs - coalesce(paused_remaining, v_secs))::double precision),
         paused_remaining = null
   where league_id = p_league and season = p_season and status = 'paused';
  if not found then raise exception 'The draft is not paused'; end if;
  perform log_commissioner(p_league, 'draft_resumed', jsonb_build_object('season', p_season));
end $$;

-- Wipes every made pick (keepers stay), empties the queues, and returns the draft to "not started".
create or replace function reset_draft(p_league uuid, p_season int) returns int
language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  if not is_commissioner(p_league) then raise exception 'Only the commissioner can reset the draft'; end if;
  -- the draft-pick trigger takes each drafted player back off the team's roster
  update draft_picks set player_id = null
   where league_id = p_league and season = p_season and not is_keeper and player_id is not null;
  get diagnostics v_n = row_count;
  delete from draft_queue where league_id = p_league and season = p_season;
  update draft_state
     set status = 'not_started', pick_started_at = null, paused_remaining = null, updated_at = now()
   where league_id = p_league and season = p_season;
  perform log_commissioner(p_league, 'draft_reset', jsonb_build_object('season', p_season, 'picks_cleared', v_n));
  return v_n;
end $$;

revoke all on function reset_draft(uuid, int) from public, anon;
grant execute on function reset_draft(uuid, int) to authenticated;

notify pgrst, 'reload schema';
