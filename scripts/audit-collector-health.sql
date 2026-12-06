-- Operator-only read-only collector health and recent gap candidates.
-- Cron success means dispatch completed, not that upstream returned fresh candles.
-- Gaps may be closures or provider gaps. Never synthesize bars or bypass provider limits.
begin read only;
set local statement_timeout='30s';
with state as (
 select 'XAUUSD'::text symbol,interval_key,true enabled,pending_id,requested_at,last_result_at,last_status,inserted_last from psp_gold_archive.collection_state
 union all
 select symbol,interval_key,enabled,pending_id,requested_at,last_result_at,last_status,inserted_last from psp_market_archive.series
)
select symbol,interval_key,enabled,last_status,last_result_at,inserted_last,
 case when not enabled then 'disabled'
 when pending_id is not null and (requested_at is null or requested_at<now()-interval '15 minutes') then 'inspect pending request'
 when last_result_at is null then 'no result yet'
 when last_status is distinct from 'ok' then 'inspect upstream result'
 when last_result_at<now()-interval '2 hours' then 'inspect result freshness'
 when pending_id is not null then 'request pending'
 else 'last result ok' end as health
from state order by 1,2;

-- Bounded lookback, observed timestamp gaps only; no inference of missing trading sessions.
with widths(interval_key,seconds) as (values ('1m',60),('5m',300),('15m',900),('30m',1800),('1h',3600),('4h',14400),('1d',86400)),
archive as (
 select symbol,interval_key,open_time from psp_market_archive.candles where open_time>=now()-interval '7 days'
 union all
 select 'XAUUSD',interval_key,open_time from psp_gold_archive.candles where open_time>=now()-interval '7 days'
), ordered as (
 select symbol,interval_key,open_time,lag(open_time) over(partition by symbol,interval_key order by open_time) as previous from archive
)
select symbol,o.interval_key,count(*) as gap_candidates,
 sum(floor(extract(epoch from (open_time-previous))/seconds)-1) as unobserved_slots,
 max(open_time-previous) as largest_gap
 from ordered o join widths w using(interval_key)
 where extract(epoch from (open_time-previous))>=2*seconds
 group by symbol,o.interval_key order by 1,2;

select j.jobname,j.schedule,j.active,count(r.runid) filter(where r.status='succeeded') as succeeded,
 count(r.runid) filter(where r.status='failed') as failed,max(r.start_time) as last_run
 from cron.job j left join cron.job_run_details r on r.jobid=j.jobid and r.start_time>=now()-interval '24 hours'
 where j.jobname in ('psp-gold-private-archive-v1','psp-multi-market-private-archive-v1')
 group by j.jobname,j.schedule,j.active order by j.jobname;
rollback;
