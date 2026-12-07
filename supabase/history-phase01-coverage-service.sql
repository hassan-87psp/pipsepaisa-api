-- Additive candidate; no legacy table alteration or public candle retrieval.
BEGIN;
CREATE SCHEMA psp_history_admin;
REVOKE ALL ON SCHEMA psp_history_admin FROM PUBLIC,anon,authenticated;
CREATE TABLE psp_history_admin.coverage_snapshot (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 captured_at timestamptz NOT NULL,
 payload jsonb NOT NULL
);
ALTER TABLE psp_history_admin.coverage_snapshot ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON psp_history_admin.coverage_snapshot FROM PUBLIC,anon,authenticated;
CREATE FUNCTION psp_history_admin.read_coverage() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE cached jsonb; captured timestamptz; result jsonb; recovery jsonb; imports jsonb;
BEGIN
 IF auth.uid() IS NULL OR psp_chart_security.is_owner_session() IS DISTINCT FROM true THEN
  RAISE EXCEPTION 'Access denied' USING ERRCODE='42501';
 END IF;
 SELECT payload,captured_at INTO cached,captured FROM psp_history_admin.coverage_snapshot WHERE singleton;
 IF cached IS NOT NULL AND captured>clock_timestamp()-interval '60 seconds' THEN RETURN cached; END IF;
 IF NOT pg_try_advisory_xact_lock(7712026120791::bigint) THEN
  IF cached IS NOT NULL THEN RETURN cached; END IF;
  RAISE EXCEPTION 'Coverage refresh busy' USING ERRCODE='55P03';
 END IF;
 -- Another transaction may have refreshed while the lock was acquired.
 SELECT payload,captured_at INTO cached,captured FROM psp_history_admin.coverage_snapshot WHERE singleton;
 IF cached IS NOT NULL AND captured>clock_timestamp()-interval '60 seconds' THEN RETURN cached; END IF;
 captured:=clock_timestamp();
 WITH raw AS (
  SELECT 'gold'::text AS archive,'XAUUSD'::text AS symbol,interval_key,open_time,upstream_source,observed_at,open_price,high_price,low_price,close_price,tick_volume FROM psp_gold_archive.candles
  UNION ALL
  SELECT 'market',symbol,interval_key,open_time,upstream_source,observed_at,open_price,high_price,low_price,close_price,tick_volume FROM psp_market_archive.candles
 ), coverage AS (
  SELECT archive,symbol,interval_key,count(*) AS candles,min(open_time) AS first_candle,max(open_time) AS last_candle,max(observed_at) AS last_observed,
   count(*) FILTER(WHERE observed_at>=date_trunc('day',captured AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS observed_today,
   count(*) FILTER(WHERE upstream_source IS NULL OR btrim(upstream_source) IN ('','not-reported')) AS unknown_upstream,
   count(*) FILTER(WHERE open_price IS NULL OR high_price IS NULL OR low_price IS NULL OR close_price IS NULL OR least(open_price,high_price,low_price,close_price)<=0 OR high_price<greatest(open_price,close_price,low_price) OR low_price>least(open_price,close_price,high_price) OR tick_volume<0 OR open_price::text IN ('NaN','Infinity','-Infinity') OR high_price::text IN ('NaN','Infinity','-Infinity') OR low_price::text IN ('NaN','Infinity','-Infinity') OR close_price::text IN ('NaN','Infinity','-Infinity')) AS invalid_rows,
   array_agg(DISTINCT coalesce(nullif(btrim(upstream_source),''),'not-reported')) AS upstream_sources
  FROM raw GROUP BY archive,symbol,interval_key
 ), series AS (
  SELECT 'gold'::text AS archive,'XAUUSD'::text AS symbol,interval_key,true AS enabled,last_result_at,last_status,inserted_last FROM psp_gold_archive.collection_state
  UNION ALL SELECT 'market',symbol,interval_key,enabled,last_result_at,last_status,inserted_last FROM psp_market_archive.series
 ), matrix AS (
  SELECT coalesce(s.archive,c.archive) archive,coalesce(s.symbol,c.symbol) symbol,coalesce(s.interval_key,c.interval_key) interval_key,coalesce(s.enabled,false) enabled,
   s.last_result_at,s.last_status,s.inserted_last,coalesce(c.candles,0) candles,c.first_candle,c.last_candle,c.last_observed,coalesce(c.observed_today,0) observed_today,coalesce(c.unknown_upstream,0) unknown_upstream,coalesce(c.invalid_rows,0) invalid_rows,coalesce(c.upstream_sources,ARRAY[]::text[]) upstream_sources,
   'Biquote'::text collection_provider,'legacy-unverified'::text rights_state,'unknown'::text price_basis,'not-classified'::text gap_state
  FROM series s FULL OUTER JOIN coverage c USING(archive,symbol,interval_key)
 )
 SELECT jsonb_build_object('captured_at',captured,'scope','legacy-private-archives','total',coalesce(sum(candles),0),'gold',coalesce(sum(candles) FILTER(WHERE archive='gold'),0),'market',coalesce(sum(candles) FILTER(WHERE archive='market'),0),
  'observed_today',coalesce(sum(observed_today),0),'first_candle',min(first_candle),'last_candle',max(last_candle),'enabled_series',count(*) FILTER(WHERE enabled),'ok_series',count(*) FILTER(WHERE enabled AND last_status='ok'),
  'invalid_rows',coalesce(sum(invalid_rows),0),'unknown_upstream',coalesce(sum(unknown_upstream),0),'archive_bytes',pg_total_relation_size('psp_gold_archive.candles'::regclass)+pg_total_relation_size('psp_market_archive.candles'::regclass),
  'database_bytes',pg_database_size(current_database()),'configured_collector_row_limit',6300000,'configured_collector_database_byte_limit',2000000000,'tested_isolated_capacity',6300000,
  'coverage',coalesce(jsonb_agg(to_jsonb(matrix) ORDER BY archive,symbol,interval_key),'[]'::jsonb))
 INTO result FROM matrix;
 IF to_regclass('psp_history_v2.gaps') IS NULL THEN recovery:=jsonb_build_object('state','not-activated');
 ELSE
  EXECUTE 'SELECT jsonb_build_object(''state'',''registry-present'',''pending'',count(*) FILTER(WHERE status IN (''pending'',''retry'',''leased'')),''recovered'',count(*) FILTER(WHERE status=''recovered''),''terminal'',count(*) FILTER(WHERE status=''terminal''),''covered_count'',coalesce(sum(covered_count),0)) FROM psp_history_v2.gaps' INTO recovery;
 END IF;
 IF to_regclass('psp_history_v2.import_jobs') IS NULL THEN imports:=jsonb_build_object('state','not-activated');
 ELSE
  EXECUTE 'SELECT jsonb_build_object(''state'',''registry-present'',''staging'',count(*) FILTER(WHERE state=''staging''),''committed'',count(*) FILTER(WHERE state=''committed''),''cancelled'',count(*) FILTER(WHERE state=''cancelled'')) FROM psp_history_v2.import_jobs' INTO imports;
 END IF;
 result:=result||jsonb_build_object('recovery',recovery,'imports',imports);
 INSERT INTO psp_history_admin.coverage_snapshot(singleton,captured_at,payload) VALUES(true,captured,result)
 ON CONFLICT(singleton) DO UPDATE SET captured_at=excluded.captured_at,payload=excluded.payload;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION psp_history_admin.read_coverage() FROM PUBLIC,anon,authenticated;
GRANT USAGE ON SCHEMA psp_history_admin TO authenticated;
GRANT EXECUTE ON FUNCTION psp_history_admin.read_coverage() TO authenticated;
CREATE FUNCTION public.psp_history_coverage_v1() RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $$SELECT psp_history_admin.read_coverage()$$;
REVOKE ALL ON FUNCTION public.psp_history_coverage_v1() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.psp_history_coverage_v1() TO authenticated;
COMMIT;
