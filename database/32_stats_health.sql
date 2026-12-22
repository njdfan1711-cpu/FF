-- =====================================================================
-- 32: Live-stats health: freshness check, alerts to you, and less realtime traffic
--
--   * stats_freshness(): is the stats feed keeping up? Feeds the status page, the in-app banner
--     and the /api/health check for uptime monitors.
--       idle     no game is being tracked right now
--       ok       the last scoreboard refresh was under 2.5 minutes ago
--       delayed  2.5 to 10 minutes ago (the app shows a "running behind" banner)
--       down     more than 10 minutes ago
--   * stats_watchdog(): runs every minute inside the database. When the state changes it sends you ONE message
--     (delayed, down, or back to normal) to a webhook you choose. It works even if Vercel is down.
--       One-time setup in the SQL Editor (pick ONE address, ntfy.sh is the easiest):
--         select vault.create_secret('https://ntfy.sh/your-private-topic-name', 'alert_webhook_url');
--       Discord and Slack webhook addresses work too. See docs/MONITORING.md.
--   * Removes the stats tables from the realtime feed. Standings no longer listens to it, so every stat change
--     was being sent out for nobody.
-- Safe to run again. Run after 31.
-- =====================================================================

alter table poll_state add column if not exists delay_state text not null default 'ok';
alter table poll_state add column if not exists delay_since timestamptz;

-- ---------- is the feed keeping up? ----------
-- "Being tracked" is the same test the 30-second cron job uses to decide whether to call the poller.
create or replace function stats_freshness() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_last timestamptz; v_live int; v_watch int; v_age int; v_state text;
begin
  select last_scoreboard_at into v_last from poll_state where id = 1;
  select count(*) filter (where status = 'in'), count(*) into v_live, v_watch
    from nfl_games
   where stats_final = false
     and kickoff_time between now() - interval '48 hours' and now() + interval '10 minutes'
     and (status in ('in', 'post') or (status = 'pre' and kickoff_time >= now() - interval '6 hours'));

  v_age := case when v_last is null then null else greatest(0, extract(epoch from now() - v_last))::int end;
  v_state := case
    when v_watch = 0 then 'idle'
    when v_age is not null and v_age <= 150 then 'ok'
    when v_age is not null and v_age <= 600 then 'delayed'
    else 'down' end;

  return jsonb_build_object('state', v_state, 'live_games', v_live, 'watching', v_watch,
                            'last_update', v_last, 'age_seconds', v_age, 'checked_at', now());
end $$;

-- ---------- the alert ----------
create or replace function stats_watchdog() returns text
language plpgsql security definer set search_path = public as $$
declare
  f jsonb := stats_freshness();
  v_new text; v_old text; v_since timestamptz; v_url text;
  v_title text; v_msg text; v_mins int; v_down_mins int;
begin
  v_new := case when f->>'state' = 'idle' then 'ok' else f->>'state' end;
  select delay_state, delay_since into v_old, v_since from poll_state where id = 1;
  if v_new is not distinct from v_old then return v_new; end if;

  update poll_state
     set delay_state = v_new,
         delay_since = case when v_new = 'ok' then null when v_old = 'ok' then now() else coalesce(delay_since, now()) end
   where id = 1;

  v_mins := coalesce(((f->>'age_seconds')::int + 30) / 60, 0);
  v_down_mins := case when v_since is null then 0 else greatest(1, extract(epoch from now() - v_since)::int / 60) end;
  if v_new = 'delayed' then
    v_title := 'Unlocked: live stats delayed';
    v_msg := format('Live stats are running behind: the last update was about %s min ago while %s game(s) are being tracked. Check Vercel logs and the ESPN feed.', v_mins, f->>'watching');
  elsif v_new = 'down' then
    v_title := 'Unlocked: live stats DOWN';
    v_msg := format('Live stats have stopped: no update for about %s min while %s game(s) are being tracked. Check the Vercel function logs for /api/poll-nfl-stats and the pg_cron job.', v_mins, f->>'watching');
  else
    v_title := 'Unlocked: live stats recovered';
    v_msg := format('Live stats are updating normally again after about %s min.', v_down_mins);
  end if;

  -- the webhook address lives in Vault; no address means no alert (the state is still tracked)
  begin
    execute 'select decrypted_secret from vault.decrypted_secrets where name = ''alert_webhook_url'' limit 1' into v_url;
  exception when others then v_url := null;
  end;

  if v_url is not null and v_url <> '' then
    begin
      if v_url like 'https://ntfy.sh/%' then
        perform net.http_post(url := 'https://ntfy.sh',
          body := jsonb_build_object('topic', substr(v_url, 17), 'title', v_title, 'message', v_msg,
                                     'priority', case when v_new = 'ok' then 3 else 4 end,
                                     'tags', jsonb_build_array(case when v_new = 'ok' then 'white_check_mark' else 'warning' end)),
          headers := jsonb_build_object('Content-Type', 'application/json'));
      elsif v_url like 'https://discord.com/api/webhooks/%' or v_url like 'https://discordapp.com/api/webhooks/%' then
        perform net.http_post(url := v_url, body := jsonb_build_object('content', '**' || v_title || '**' || E'\n' || v_msg),
          headers := jsonb_build_object('Content-Type', 'application/json'));
      elsif v_url like 'https://hooks.slack.com/%' then
        perform net.http_post(url := v_url, body := jsonb_build_object('text', '*' || v_title || '*' || E'\n' || v_msg),
          headers := jsonb_build_object('Content-Type', 'application/json'));
      else
        perform net.http_post(url := v_url,
          body := jsonb_build_object('title', v_title, 'message', v_msg, 'text', v_title || ': ' || v_msg, 'content', v_title || ': ' || v_msg),
          headers := jsonb_build_object('Content-Type', 'application/json'));
      end if;
    exception when others then null;   -- a failed alert must never break the check
    end;
  end if;
  return v_new;
end $$;

-- every minute, inside the database
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('stats-watchdog', '* * * * *', 'select public.stats_watchdog()');
  end if;
end $$;

-- ---------- stop sending every stat change to browsers ----------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'player_game_stats') then
      alter publication supabase_realtime drop table public.player_game_stats;
    end if;
    if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'nfl_games') then
      alter publication supabase_realtime drop table public.nfl_games;
    end if;
  end if;
end $$;

-- ---------- access ----------
revoke all on function stats_freshness() from public, anon;
revoke all on function stats_watchdog()  from public, anon, authenticated;
grant execute on function stats_freshness() to authenticated, service_role;
grant execute on function stats_watchdog()  to service_role;

notify pgrst, 'reload schema';
