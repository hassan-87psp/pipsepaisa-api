\set ON_ERROR_STOP on
-- Isolated schema fixture: no production records, no auth credentials.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('fixture.uid',true),'')::uuid$$;
CREATE SCHEMA psp_chart_security;
CREATE FUNCTION psp_chart_security.is_owner_session() RETURNS boolean LANGUAGE sql STABLE AS $$SELECT CASE WHEN current_setting('fixture.owner',true)='unknown' THEN NULL ELSE coalesce(current_setting('fixture.owner',true)='yes',false) END$$;
CREATE SCHEMA psp_gold_archive;
CREATE SCHEMA psp_market_archive;
CREATE TABLE psp_gold_archive.candles(interval_key text,open_time timestamptz,open_price numeric,high_price numeric,low_price numeric,close_price numeric,tick_volume bigint,upstream_source text,observed_at timestamptz DEFAULT now(),PRIMARY KEY(interval_key,open_time));
CREATE TABLE psp_market_archive.candles(symbol text,interval_key text,open_time timestamptz,open_price numeric,high_price numeric,low_price numeric,close_price numeric,tick_volume bigint,upstream_source text,observed_at timestamptz DEFAULT now(),PRIMARY KEY(symbol,interval_key,open_time));
CREATE TABLE psp_gold_archive.collection_state(interval_key text PRIMARY KEY,last_result_at timestamptz,last_status text,inserted_last integer);
CREATE TABLE psp_market_archive.series(symbol text,interval_key text,enabled boolean,last_result_at timestamptz,last_status text,inserted_last integer,PRIMARY KEY(symbol,interval_key));
INSERT INTO psp_gold_archive.candles(interval_key,open_time,open_price,high_price,low_price,close_price,tick_volume,upstream_source) VALUES('1m','2024-01-01 UTC',100,102,99,101,1,'not-reported'),('1m','2024-01-01 00:01 UTC',100,102,99,101,2,'not-reported');
INSERT INTO psp_market_archive.candles(symbol,interval_key,open_time,open_price,high_price,low_price,close_price,tick_volume,upstream_source) VALUES('EURUSD','1m','2024-01-01 UTC',1,2,0.5,1.1,2,'fixture-source');
INSERT INTO psp_gold_archive.collection_state VALUES('1m',now(),'ok',2),('5m',now(),'ok',0);
INSERT INTO psp_market_archive.series VALUES('EURUSD','1m',true,now(),'ok',1),('ETHUSD','1m',false,now(),'disabled',0);
\ir ../supabase/history-phase01-coverage-service.sql
DO $$
BEGIN
 IF has_function_privilege('anon','public.psp_history_coverage_v1()','EXECUTE') THEN RAISE EXCEPTION 'Anonymous RPC exposed'; END IF;
 IF has_table_privilege('authenticated','psp_history_admin.coverage_snapshot','SELECT') OR has_table_privilege('authenticated','psp_history_admin.coverage_snapshot','INSERT') THEN RAISE EXCEPTION 'Snapshot table exposed'; END IF;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='psp_history_admin.coverage_snapshot'::regclass) THEN RAISE EXCEPTION 'RLS disabled';END IF;
END $$;
SET ROLE authenticated;
SELECT set_config('fixture.uid','11111111-1111-4111-8111-111111111111',false);
SELECT set_config('fixture.owner','no',false);
DO $$DECLARE denied boolean:=false;BEGIN
 BEGIN PERFORM public.psp_history_coverage_v1();EXCEPTION WHEN insufficient_privilege THEN denied:=true;END;
 IF NOT denied THEN RAISE EXCEPTION 'Non-owner read accepted';END IF;
END$$;
SELECT set_config('fixture.owner','yes',false);
DO $$DECLARE p jsonb;BEGIN
 p:=public.psp_history_coverage_v1();
 IF (p->>'total')::int<>3 OR (p->>'gold')::int<>2 OR (p->>'market')::int<>1 OR (p->>'observed_today')::int<>3 OR (p->>'enabled_series')::int<>3 OR (p->>'ok_series')::int<>3 OR (p->>'unknown_upstream')::int<>2 OR (p->>'invalid_rows')::int<>0 OR jsonb_array_length(p->'coverage')<>4 THEN RAISE EXCEPTION 'Incorrect coverage aggregate';END IF;
 IF p->'recovery'->>'state'<>'not-activated' OR p->'imports'->>'state'<>'not-activated' THEN RAISE EXCEPTION 'Unknown features misreported';END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p->'coverage') r WHERE r->>'symbol'='XAUUSD' AND r->>'interval_key'='5m' AND (r->>'candles')::int=0) THEN RAISE EXCEPTION 'Empty series hidden';END IF;
 IF p::text LIKE '%open_price%' OR p::text LIKE '%close_price%' THEN RAISE EXCEPTION 'Raw price data leaked';END IF;
END$$;
RESET ROLE;
INSERT INTO psp_gold_archive.candles(interval_key,open_time,open_price,high_price,low_price,close_price,tick_volume,upstream_source) VALUES('1m','2024-01-01 00:02 UTC',100,102,99,101,2,'not-reported');
SET ROLE authenticated;
DO $$BEGIN IF (public.psp_history_coverage_v1()->>'total')::int<>3 THEN RAISE EXCEPTION 'Cache not bounded';END IF;END$$;
SELECT set_config('fixture.owner','no',false);
DO $$DECLARE denied boolean:=false;BEGIN
 BEGIN PERFORM public.psp_history_coverage_v1();EXCEPTION WHEN insufficient_privilege THEN denied:=true;END;
 IF NOT denied THEN RAISE EXCEPTION 'Revoked owner can read cache';END IF;
END$$;
SELECT set_config('fixture.owner','unknown',false);
DO $$DECLARE denied boolean:=false;BEGIN
 BEGIN PERFORM public.psp_history_coverage_v1();EXCEPTION WHEN insufficient_privilege THEN denied:=true;END;
 IF NOT denied THEN RAISE EXCEPTION 'Indeterminate owner can read cache';END IF;
END$$;
RESET ROLE;
UPDATE psp_history_admin.coverage_snapshot SET captured_at=now()-interval '61 seconds';
SET ROLE authenticated;
SELECT set_config('fixture.owner','yes',false);
DO $$BEGIN IF (public.psp_history_coverage_v1()->>'total')::int<>4 THEN RAISE EXCEPTION 'Expired cache not refreshed';END IF;END$$;
RESET ROLE;
SELECT 'PRIVATE_COVERAGE_SNAPSHOT_ACCEPTANCE_PASS';
