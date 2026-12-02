-- =====================================================================
-- Run AFTER 01, 03 and 04, and AFTER the website (with its /api/poll-nfl-stats function)
-- is live on Vercel. Replace the two placeholders marked  <<< EDIT >>>  first.
-- =====================================================================

-- 1. Push live changes to browsers (Supabase Realtime)
alter publication supabase_realtime add table nfl_games, player_game_stats;

-- 2. Extensions used for scheduling
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 3. Keep the poller's address and shared secret in Vault (not in the job text)
select vault.create_secret('https://YOUR-APP.vercel.app/api/poll-nfl-stats', 'poll_url');   -- <<< EDIT >>> your Vercel URL + /api/poll-nfl-stats
select vault.create_secret('PASTE-THE-SAME-POLL_SECRET-YOU-SET-IN-VERCEL', 'poll_secret');  -- <<< EDIT >>>

-- 4. Every 30 seconds, call the poller, but ONLY when it has something to do:
--    a game is live, about to start (10 min), or finished and still waiting on final stats;
--    or the schedule hasn't been refreshed in 30 minutes. On a quiet Tuesday this sends
--    almost nothing to Vercel.
select cron.schedule(
  'poll-nfl-stats',
  '30 seconds',
  $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'poll_url'),
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'x-poll-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'poll_secret')
               ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 25000
  )
  where exists (
          select 1 from public.nfl_games
           where stats_final = false
             and kickoff_time between now() - interval '48 hours' and now() + interval '10 minutes'
             and (status in ('in', 'post') or (status = 'pre' and kickoff_time >= now() - interval '6 hours'))
        )
     or coalesce((select last_scoreboard_at from public.poll_state where id = 1), 'epoch'::timestamptz)
          < now() - interval '30 minutes';
  $$
);

-- 5. Draft pick clock: every 10 seconds, auto-pick for any team whose clock ran out.
--    Does nothing unless a draft is live (needs 04_scoring_schedule_draft.sql to have been run).
select cron.schedule('draft-autopick', '10 seconds', $$ select public.run_draft_autopicks() $$);

-- Handy later:
--   Pause:   select cron.unschedule('poll-nfl-stats');
--   History: select status, return_message, start_time
--              from cron.job_run_details order by start_time desc limit 10;
--   Poller replies: select status_code, content from net._http_response order by created desc limit 5;
select cron.schedule(
  'cron-history-cleanup', '0 4 * * *',
  $$ delete from cron.job_run_details where end_time < now() - interval '3 days' $$
);
