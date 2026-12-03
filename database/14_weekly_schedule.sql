-- =====================================================================
-- 14: Weekly rollover schedule (blind-bid processing + lineups copied forward)
-- Run LAST, once, like 02. Needs the pg_cron extension (the same one 02 uses).
-- Every 10 minutes it checks whether a new NFL week has begun (Tuesday 12:00 AM Eastern).
-- If so it processes blind bids (when turned on) and copies each team's lineup to the new week.
-- It is safe to run often: it only acts once per week.
-- =====================================================================
create extension if not exists pg_cron;
select cron.unschedule(jobid) from cron.job where jobname = 'ff-weekly-rollover';
select cron.schedule('ff-weekly-rollover', '*/10 * * * *', $$select run_scheduled_waivers()$$);
