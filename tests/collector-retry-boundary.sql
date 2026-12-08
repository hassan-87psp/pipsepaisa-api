\set ON_ERROR_STOP on
-- Only the disposable CI database may execute these tests.
DO $$BEGIN IF current_database()<>'history_fixture' OR to_regnamespace('psp_gold_archive') IS NOT NULL OR to_regnamespace('psp_market_archive') IS NOT NULL THEN RAISE EXCEPTION 'Not a fresh isolated fixture';END IF;END$$;
CREATE SCHEMA net;
CREATE SCHEMA psp_gold_archive;
CREATE SCHEMA psp_market_archive;
CREATE TABLE net._http_response(id bigint,status_code integer,timed_out boolean,error_msg text,content text,created timestamptz DEFAULT now());
CREATE TABLE net.fixture_requests(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,url text,params jsonb,timeout_ms integer);
-- Records request intents only. No extension or network access.
CREATE FUNCTION net.http_get(url text,params jsonb,timeout_milliseconds integer) RETURNS bigint LANGUAGE sql AS $$INSERT INTO net.fixture_requests(url,params,timeout_ms) VALUES($1,$2,$3) RETURNING id$$;
CREATE TABLE psp_gold_archive.collection_state(interval_key text PRIMARY KEY CHECK(interval_key IN ('1m','5m','15m','30m','1h','4h','1d')),pending_id bigint,requested_at timestamptz,last_result_at timestamptz,last_status text,inserted_last integer NOT NULL DEFAULT 0);
CREATE TABLE psp_market_archive.series(symbol text CHECK(symbol ~ '^[A-Z0-9._-]{1,32}$' AND symbol<>'XAUUSD'),interval_key text CHECK(interval_key IN ('1m','5m','15m','30m','1h','4h','1d')),enabled boolean NOT NULL DEFAULT false,pending_id bigint,requested_at timestamptz,last_result_at timestamptz,last_status text,inserted_last integer NOT NULL DEFAULT 0,PRIMARY KEY(symbol,interval_key));
CREATE TABLE psp_gold_archive.candles(interval_key text CHECK(interval_key IN ('1m','5m','15m','30m','1h','4h','1d')),open_time timestamptz,open_price numeric NOT NULL CHECK(open_price>0),high_price numeric NOT NULL,low_price numeric NOT NULL CHECK(low_price>0),close_price numeric NOT NULL CHECK(close_price>0),tick_volume bigint CHECK(tick_volume>=0),upstream_source text NOT NULL DEFAULT 'not-reported' CHECK(char_length(upstream_source) BETWEEN 1 AND 120),observed_at timestamptz NOT NULL DEFAULT now(),CHECK(high_price>=greatest(open_price,low_price,close_price) AND low_price<=least(open_price,close_price)),PRIMARY KEY(interval_key,open_time));
CREATE TABLE psp_market_archive.candles(symbol text,interval_key text,open_time timestamptz,open_price numeric NOT NULL CHECK(open_price>0),high_price numeric NOT NULL,low_price numeric NOT NULL CHECK(low_price>0),close_price numeric NOT NULL CHECK(close_price>0),tick_volume bigint CHECK(tick_volume>=0),upstream_source text NOT NULL CHECK(char_length(upstream_source) BETWEEN 1 AND 120),observed_at timestamptz NOT NULL DEFAULT now(),CHECK(high_price>=greatest(open_price,low_price,close_price) AND low_price<=least(open_price,close_price)),PRIMARY KEY(symbol,interval_key,open_time),FOREIGN KEY(symbol,interval_key) REFERENCES psp_market_archive.series(symbol,interval_key));
ALTER TABLE psp_gold_archive.candles ENABLE ROW LEVEL SECURITY;
ALTER TABLE psp_market_archive.candles ENABLE ROW LEVEL SECURITY;
\set isolated_collector_fixture true
\ir collector-production-snapshot.sql
CREATE SCHEMA fixture;
CREATE FUNCTION fixture.assert(ok boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION '%',msg;END IF;END$$;
CREATE FUNCTION fixture.bar(t timestamptz) RETURNS jsonb LANGUAGE sql AS $$SELECT jsonb_build_object('openTime',to_char(t AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'open',100,'high',103,'low',99,'close',102,'isOpen',false,'tickVolume',5)$$;
CREATE FUNCTION fixture.reply(sym text,id bigint,bars jsonb,code integer DEFAULT 200,timeout boolean DEFAULT false) RETURNS void LANGUAGE sql AS $$INSERT INTO net._http_response(id,status_code,timed_out,content) VALUES(id,code,timeout,jsonb_build_object('symbol',sym,'interval','1m','bars',bars)::text)$$;
INSERT INTO psp_gold_archive.collection_state(interval_key) VALUES('1m');
INSERT INTO psp_market_archive.series(symbol,interval_key,enabled) VALUES('EURUSD','1m',true);

ALTER TABLE net._http_response ADD COLUMN headers jsonb;
CREATE ROLE anon;
CREATE ROLE authenticated;
\ir ../supabase/history-phase01-collector-retry.sql
SELECT fixture.assert(psp_collector_control.total_rows()=0,'missing central schema compatibility');
\ir ../supabase/history-phase01-shadow-schema.sql
-- Explicit time and byte-boundary arithmetic, no large synthetic storage allocation.
SELECT fixture.assert(psp_collector_control.has_room(1999999999) AND NOT psp_collector_control.has_room(2000000000) AND NOT psp_collector_control.has_room(2000000001),'byte cap boundary incorrect');
SELECT fixture.assert(psp_collector_control.retry_delay(1,'transport',NULL,now(),0)=interval '5 minutes','first delay');
SELECT fixture.assert(psp_collector_control.retry_delay(2,'transport',NULL,now(),0)=interval '10 minutes','second delay');
SELECT fixture.assert(psp_collector_control.retry_delay(16,'transport',NULL,now(),60)=interval '6 hours 1 minute','retry bound');
SELECT fixture.assert(psp_collector_control.retry_delay(1,'rate-limit','3600',now(),0)=interval '1 hour','Retry-After seconds');
SELECT fixture.assert(psp_collector_control.retry_delay(1,'rate-limit','Mon, 07 Dec 2026 07:00:00 GMT','2026-12-07 06:00:00 UTC',0)=interval '1 hour','Retry-After HTTP date');
SELECT fixture.assert(psp_collector_control.retry_delay(1,'rate-limit','invalid',now(),0)=interval '15 minutes','invalid Retry-After');
DO $$
DECLARE g bigint;m bigint;g_delay interval;m_delay interval;requests bigint;t timestamptz:=date_trunc('minute',now())-interval '1 day';
BEGIN
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 SELECT pending_id INTO g FROM psp_gold_archive.collection_state;SELECT pending_id INTO m FROM psp_market_archive.series;
 INSERT INTO net._http_response(id,status_code,timed_out,content,headers) VALUES(g,429,false,'{}','{"Retry-After":"3600"}'),(m,503,false,'{}','{}');
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 PERFORM fixture.assert((SELECT consecutive_failures=1 AND failure_category='rate-limit' AND next_eligible_at-last_result_at=interval '1 hour' FROM psp_gold_archive.collection_state),'gold rate limit retry');
 PERFORM fixture.assert((SELECT consecutive_failures=1 AND failure_category='provider-unavailable' AND next_eligible_at-last_result_at BETWEEN interval '5 minutes' AND interval '6 minutes' FROM psp_market_archive.series),'market retry');
 UPDATE psp_gold_archive.collection_state SET requested_at=now()-interval '2 hours';UPDATE psp_market_archive.series SET requested_at=now()-interval '2 hours';
 SELECT count(*) INTO requests FROM net.fixture_requests;
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 PERFORM fixture.assert((SELECT count(*) FROM net.fixture_requests)=requests,'retry gate bypassed');
 UPDATE psp_gold_archive.collection_state SET next_eligible_at=now()-interval '1 second';UPDATE psp_market_archive.series SET next_eligible_at=now()-interval '1 second';
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 SELECT pending_id INTO g FROM psp_gold_archive.collection_state;SELECT pending_id INTO m FROM psp_market_archive.series;
 PERFORM fixture.assert(g IS NOT NULL AND m IS NOT NULL,'eligible retry not queued');
 INSERT INTO net._http_response(id,status_code,timed_out,content) VALUES(g,503,false,'{}'),(m,200,true,'{}');
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 PERFORM fixture.assert((SELECT consecutive_failures=2 AND next_eligible_at-last_result_at BETWEEN interval '10 minutes' AND interval '11 minutes' FROM psp_gold_archive.collection_state),'second gold delay');
 PERFORM fixture.assert((SELECT consecutive_failures=2 AND next_eligible_at-last_result_at BETWEEN interval '10 minutes' AND interval '11 minutes' FROM psp_market_archive.series),'second market delay');
 UPDATE psp_gold_archive.collection_state SET next_eligible_at=now()-interval '1 second',requested_at=now()-interval '2 hours';UPDATE psp_market_archive.series SET next_eligible_at=now()-interval '1 second',requested_at=now()-interval '2 hours';
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 SELECT pending_id INTO g FROM psp_gold_archive.collection_state;SELECT pending_id INTO m FROM psp_market_archive.series;
 PERFORM fixture.reply('XAUUSD',g,jsonb_build_array(fixture.bar(t)));PERFORM fixture.reply('EURUSD',m,jsonb_build_array(fixture.bar(t)));
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 PERFORM fixture.assert((SELECT consecutive_failures=0 AND next_eligible_at='-infinity' AND last_success_inserted=1 AND last_success_at IS NOT NULL FROM psp_gold_archive.collection_state),'gold retry reset');
 PERFORM fixture.assert((SELECT consecutive_failures=0 AND next_eligible_at='-infinity' AND last_success_inserted=1 AND last_success_at IS NOT NULL FROM psp_market_archive.series),'market retry reset');
 PERFORM fixture.assert((SELECT count(*) FROM psp_gold_archive.candles)=1 AND (SELECT count(*) FROM psp_market_archive.candles)=1,'success rows');
END$$;
-- Test the actual collector control flow at simulated disk-size readings.
-- Only fixture replaces the helper, after testing the exact production predicate above.
BEGIN;
ALTER FUNCTION psp_collector_control.has_room(bigint) RENAME TO original_has_room;
CREATE FUNCTION psp_collector_control.has_room(p_bytes bigint) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT psp_collector_control.original_has_room(current_setting('fixture.reported_bytes')::bigint)$$;
DO $$DECLARE requests bigint;g bigint;m bigint;t timestamptz:=date_trunc('minute',now())-interval '2 days';BEGIN
 UPDATE psp_gold_archive.collection_state SET requested_at=NULL,pending_id=NULL;
 UPDATE psp_market_archive.series SET requested_at=NULL,pending_id=NULL;
 SELECT count(*) INTO requests FROM net.fixture_requests;
 FOR i IN 0..1 LOOP
  PERFORM set_config('fixture.reported_bytes',(2000000000::bigint+i)::text,true);
  PERFORM fixture.assert((psp_gold_archive.collect_tick()->>'storage_cap')::boolean AND (psp_market_archive.collect_tick()->>'storage_cap')::boolean,'storage guard bypass');
  PERFORM fixture.assert((SELECT count(*) FROM net.fixture_requests)=requests,'request queued above byte cap');
 END LOOP;
 PERFORM set_config('fixture.reported_bytes','1999999999',true);
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 SELECT pending_id INTO g FROM psp_gold_archive.collection_state;SELECT pending_id INTO m FROM psp_market_archive.series;
 PERFORM fixture.assert(g IS NOT NULL AND m IS NOT NULL,'below-cap eligibility failed');
 PERFORM fixture.reply('XAUUSD',g,jsonb_build_array(fixture.bar(t)));PERFORM fixture.reply('EURUSD',m,jsonb_build_array(fixture.bar(t)));
 PERFORM set_config('fixture.reported_bytes','2000000001',true);
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 PERFORM fixture.assert((SELECT count(*) FROM psp_gold_archive.candles)=1 AND (SELECT count(*) FROM psp_market_archive.candles)=1,'cap refusal changed records');
 PERFORM set_config('fixture.reported_bytes','1999999999',true);
 UPDATE psp_gold_archive.collection_state SET requested_at=NULL,next_eligible_at='-infinity';
 UPDATE psp_market_archive.series SET requested_at=NULL,next_eligible_at='-infinity';
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 SELECT pending_id INTO g FROM psp_gold_archive.collection_state;SELECT pending_id INTO m FROM psp_market_archive.series;
 PERFORM fixture.reply('XAUUSD',g,jsonb_build_array(fixture.bar(t)));PERFORM fixture.reply('EURUSD',m,jsonb_build_array(fixture.bar(t)));
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 PERFORM fixture.assert((SELECT count(*) FROM psp_gold_archive.candles)=2 AND (SELECT count(*) FROM psp_market_archive.candles)=2,'below-cap recovery failed');
END$$;
ROLLBACK;
SELECT fixture.assert((SELECT count(*) FROM psp_gold_archive.candles)=1 AND (SELECT count(*) FROM psp_market_archive.candles)=1,'fixture rollback lost legacy');
SELECT 'COLLECTOR_RETRY_BYTE_BOUNDARY_PASS';

-- Central and legacy candles share the same admission count. Real rows first.
BEGIN;
INSERT INTO psp_history_v2.series(collection_provider,upstream_source,instrument,source_symbol,timeframe,price_basis,source_timezone,volume_type,calendar_id,origin,rights_state,rights_evidence_ref)
VALUES('fixture','fixture','XAUUSD','XAUUSD','M1','bid','UTC','none','fixture','native','approved','SYNTHETIC ONLY');
INSERT INTO psp_history_v2.candles(series_id,open_time,end_time,open_price,high_price,low_price,close_price,is_closed,is_incomplete,source_revision)
SELECT id,'2024-01-01 UTC','2024-01-01 00:01 UTC',100,102,99,101,true,false,'fixture' FROM psp_history_v2.series;
SELECT fixture.assert(psp_collector_control.total_rows()=3,'central archive omitted from shared count');
-- Simulate the row cap, not six million inserted rows. Confirm all three legacy entrypoints refuse.
ALTER FUNCTION psp_collector_control.total_rows() RENAME TO original_total_rows;
CREATE FUNCTION psp_collector_control.total_rows() RETURNS bigint LANGUAGE sql VOLATILE AS $fixture_cap$SELECT 6300000::bigint$fixture_cap$;
DO $$DECLARE requests bigint;BEGIN
 UPDATE psp_gold_archive.collection_state SET requested_at=NULL,pending_id=NULL;
 UPDATE psp_market_archive.series SET requested_at=NULL,pending_id=NULL;
 SELECT count(*) INTO requests FROM net.fixture_requests;
 PERFORM fixture.assert((psp_gold_archive.collect_tick()->>'storage_cap')::boolean,'gold combined row cap bypass');
 PERFORM fixture.assert((psp_market_archive.collect_tick()->>'storage_cap')::boolean,'market combined row cap bypass');
 PERFORM fixture.assert(psp_market_archive.ingest_response(0,'EURUSD','1m')->>'status'='storage-cap','market ingest combined row cap bypass');
 PERFORM fixture.assert((SELECT count(*) FROM net.fixture_requests)=requests,'request above shared cap');
END$$;
ROLLBACK;
SELECT 'SHARED_ARCHIVE_ROW_ADMISSION_PASS';
