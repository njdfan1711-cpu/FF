-- =====================================================================
-- 17: Trades expire after 2 days, and GMs get alerts for trades waiting on them.
-- Run AFTER 13 (and 16). Safe to run more than once.
--
-- The 2 days are per step:
--   * the other GM has 2 days from the offer to accept or decline
--   * once they accept, the commissioner has 2 days to approve or reject
-- A trade nobody answered in time becomes "expired" (same as denied; nothing moves).
-- =====================================================================
alter table trades add column if not exists expires_at timestamptz;

alter table trades drop constraint if exists trades_status_check;
alter table trades add constraint trades_status_check
  check (status in ('pending_partner', 'pending_commissioner', 'approved', 'declined', 'rejected', 'cancelled', 'expired'));

-- Trades that are already open get a fresh 2 days, so nothing expires the moment this file runs
update trades set expires_at = now() + interval '2 days'
 where expires_at is null and status in ('pending_partner', 'pending_commissioner');

-- Sets the clock when a trade is offered, restarts it when the other GM accepts, and refuses any answer that comes too late
create or replace function trades_expiry_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.expires_at := coalesce(new.expires_at, now() + interval '2 days');
    return new;
  end if;
  if new.status is distinct from old.status then
    if old.status in ('pending_partner', 'pending_commissioner')
       and old.expires_at is not null and old.expires_at <= now()
       and new.status not in ('expired', 'cancelled') then
      raise exception 'This trade expired because it was not answered within 2 days';
    end if;
    new.expires_at := case when new.status in ('pending_partner', 'pending_commissioner')
                           then now() + interval '2 days' else null end;
  end if;
  return new;
end $$;
drop trigger if exists trades_expiry_guard on trades;
create trigger trades_expiry_guard before insert or update on trades
  for each row execute function trades_expiry_guard();

-- Expires every open trade that ran out of time. Returns how many. Safe for anyone to run: it only touches trades past their deadline.
create or replace function expire_stale_trades() returns int
language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  with x as (
    update trades set status = 'expired', updated_at = now(), resolved_at = now(),
           commissioner_note = case when status = 'pending_partner'
             then 'Expired automatically: the other GM did not answer within 2 days'
             else 'Expired automatically: the commissioner did not act within 2 days' end
     where status in ('pending_partner', 'pending_commissioner')
       and expires_at is not null and expires_at <= now()
    returning 1)
  select count(*) into v_n from x;
  return v_n;
end $$;
revoke all on function expire_stale_trades() from public, anon;
grant execute on function expire_stale_trades() to authenticated, service_role;

-- Trades waiting on ME: 'respond' = I'm the GM who got the offer, 'approve' = I'm the commissioner and it needs my OK
create or replace function my_trade_alerts(p_league uuid)
returns table (trade_id uuid, kind text, proposer_name text, partner_name text, item_count int,
               expires_at timestamptz, created_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if not is_league_member(p_league) then return; end if;
  perform expire_stale_trades();
  return query
    select t.id,
           case when t.status = 'pending_partner' then 'respond' else 'approve' end,
           pt.name, tt.name,
           (select count(*)::int from trade_items i where i.trade_id = t.id),
           t.expires_at, t.created_at
      from trades t
      join teams pt on pt.id = t.proposer_team_id
      join teams tt on tt.id = t.partner_team_id
     where t.league_id = p_league
       and ((t.status = 'pending_partner' and owns_team(t.partner_team_id))
         or (t.status = 'pending_commissioner' and is_commissioner(p_league)))
     order by t.created_at;
end $$;
revoke all on function my_trade_alerts(uuid) from public, anon;
grant execute on function my_trade_alerts(uuid) to authenticated;

-- Also expire trades in the background every 10 minutes (needs pg_cron, which file 14 already turned on)
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'ff-expire-trades';
    perform cron.schedule('ff-expire-trades', '*/10 * * * *', 'select public.expire_stale_trades()');
  end if;
end $$;

notify pgrst, 'reload schema';
