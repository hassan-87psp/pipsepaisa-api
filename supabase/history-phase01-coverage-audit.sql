-- Read-only administrator diagnostic. Run in a trusted SQL session only.
-- No raw candles, no user data, no grants, no writes. Missing intervals are
-- not inferred here: a calendar/price-series definition is required.
WITH candle_rows AS (
 SELECT 'gold' AS archive,'XAUUSD' AS symbol,interval_key,open_time,open_price,high_price,low_price,close_price,tick_volume,upstream_source,observed_at FROM psp_gold_archive.candles
 UNION ALL
 SELECT 'market',symbol,interval_key,open_time,open_price,high_price,low_price,close_price,tick_volume,upstream_source,observed_at FROM psp_market_archive.candles
), series AS (
 SELECT 'gold' AS archive,'XAUUSD' AS symbol,interval_key,last_result_at,last_status,inserted_last,true AS enabled FROM psp_gold_archive.collection_state
 UNION ALL
 SELECT 'market',symbol,interval_key,last_result_at,last_status,inserted_last,enabled FROM psp_market_archive.series
), coverage AS (
 SELECT archive,symbol,interval_key,upstream_source,count(*) AS candle_count,min(open_time) AS first_candle,max(open_time) AS last_candle,max(observed_at) AS last_observed,
 count(*) FILTER (WHERE open_price IS NULL OR high_price IS NULL OR low_price IS NULL OR close_price IS NULL OR open_price<=0 OR high_price<=0 OR low_price<=0 OR close_price<=0 OR high_price<greatest(open_price,close_price,low_price) OR low_price>least(open_price,close_price,high_price) OR tick_volume<0) AS invalid_rows,
 count(*) FILTER (WHERE upstream_source IS NULL OR btrim(upstream_source) IN ('','not-reported')) AS unknown_source_rows
 FROM candle_rows GROUP BY archive,symbol,interval_key,upstream_source
)
SELECT coalesce(s.archive,c.archive) AS archive,coalesce(s.symbol,c.symbol) AS symbol,coalesce(s.interval_key,c.interval_key) AS interval_key,s.enabled,s.last_result_at,s.last_status,s.inserted_last,
 c.upstream_source,coalesce(c.candle_count,0) AS candle_count,c.first_candle,c.last_candle,c.last_observed,coalesce(c.invalid_rows,0) AS invalid_rows,coalesce(c.unknown_source_rows,0) AS unknown_source_rows
 FROM series s FULL OUTER JOIN coverage c USING(archive,symbol,interval_key)
 ORDER BY 1,2,3,c.upstream_source;

-- Actual table and index footprint; not a capacity benchmark.
SELECT n.nspname AS archive,c.relname,pg_total_relation_size(c.oid) AS total_bytes,c.relrowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname IN ('psp_gold_archive','psp_market_archive') AND c.relname='candles';

-- Confirm staggered schedules without exposing job command text or credentials.
SELECT jobname,schedule,active FROM cron.job WHERE jobname IN ('psp-gold-private-archive-v1','psp-multi-market-private-archive-v1') ORDER BY jobname;
