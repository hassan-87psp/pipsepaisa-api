-- Read-only operator audit. Run with a trusted database operator, never via browser or public RPC.
-- No migrations, inserts, deletes, credentials or provider activation.
begin read only;
set local statement_timeout = '30s';

with symbols(symbol) as (values ('XAUUSD'),('EURUSD'),('BTCUSD'),('ETHUSD'),('US30'),('XRPUSD'),('LTCUSD'),('SOLUSD'),('BNBUSD')),
intervals(interval_key) as (values ('1m'),('5m'),('15m'),('30m'),('1h'),('4h'),('1d')),
archive as (
 select symbol,interval_key,open_time,open_price,high_price,low_price,close_price from psp_market_archive.candles
 union all
 select 'XAUUSD',interval_key,open_time,open_price,high_price,low_price,close_price from psp_gold_archive.candles
), coverage as (
 select symbol,interval_key,count(*) as stored_rows,count(distinct open_time) as distinct_candles,
 min(open_time) as oldest,max(open_time) as newest,
 count(*) filter (where open_price is null or high_price is null or low_price is null or close_price is null or low_price<=0 or low_price>least(open_price,close_price) or high_price<greatest(open_price,close_price) or high_price<low_price or open_price::text in ('NaN','Infinity','-Infinity') or high_price::text in ('NaN','Infinity','-Infinity') or low_price::text in ('NaN','Infinity','-Infinity') or close_price::text in ('NaN','Infinity','-Infinity')) as invalid_ohlc
 from archive group by symbol,interval_key
)
select s.symbol,i.interval_key,coalesce(c.stored_rows,0) as stored_rows,coalesce(c.distinct_candles,0) as distinct_candles,
 greatest(100000-coalesce(c.distinct_candles,0),0) as remaining_to_capacity_target,
 coalesce(c.stored_rows-c.distinct_candles,0) as overlapping_rows,coalesce(c.invalid_ohlc,0) as invalid_ohlc,c.oldest,c.newest
 from symbols s cross join intervals i left join coverage c using(symbol,interval_key) order by 1,2;

-- Estimates, not quotas or a guarantee of actual historical availability.
with relations as (
 select c.oid,c.reltuples::numeric as estimated_rows,pg_total_relation_size(c.oid) as bytes
 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('psp_market_archive','psp_gold_archive') and c.relname='candles' and c.relkind='r'
), totals as (
 select sum(bytes) as archive_bytes,sum(estimated_rows) as estimated_rows from relations
)
select pg_database_size(current_database()) as database_bytes,archive_bytes,estimated_rows,
 case when estimated_rows>0 then ceil(archive_bytes::numeric/estimated_rows*6300000) end as projected_archive_bytes,
 case when estimated_rows>0 then pg_database_size(current_database())-archive_bytes+ceil(archive_bytes::numeric/estimated_rows*6300000) end as projected_database_bytes
 from totals;

select schemaname,indexname,indexdef from pg_indexes
 where schemaname in ('psp_market_archive','psp_gold_archive') and tablename='candles' order by schemaname,indexname;
explain (analyze,buffers) select open_time,open_price,high_price,low_price,close_price from psp_gold_archive.candles
 where interval_key='1m' and open_time<now() order by open_time desc limit 1000;
explain (analyze,buffers) select open_time,open_price,high_price,low_price,close_price from psp_market_archive.candles
 where symbol='BTCUSD' and interval_key='1m' and open_time<now() order by open_time desc limit 1000;
rollback;
