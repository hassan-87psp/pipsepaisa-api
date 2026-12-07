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
DO $$
DECLARE g bigint;m bigint;t timestamptz:=date_trunc('minute',now())-interval '1 day';r jsonb;b jsonb;
BEGIN
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 SELECT pending_id INTO g FROM psp_gold_archive.collection_state;SELECT pending_id INTO m FROM psp_market_archive.series;
 PERFORM fixture.assert(g IS NOT NULL AND m IS NOT NULL AND g<>m,'initial queue failed');
 PERFORM fixture.assert((SELECT count(*) FROM net.fixture_requests)=2,'request intent count');
 -- Delayed provider response: still waiting, not dropped or re-requested.
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 PERFORM fixture.assert((SELECT pending_id FROM psp_gold_archive.collection_state)=g AND (SELECT pending_id FROM psp_market_archive.series)=m,'delayed response lost');
 b:=fixture.bar(t);
 PERFORM fixture.reply('XAUUSD',g,jsonb_build_array(b,b,b||'{"isOpen":true}',b||'{"partial":true}',b||'{"high":1}',b||'{"tickVolume":-1}',b||jsonb_build_object('openTime','bad-time')));
 PERFORM fixture.reply('EURUSD',m,jsonb_build_array(b,b,b||'{"isOpen":true}',b||'{"partial":true}',b||'{"low":200}',b||'{"tickVolume":-1}',b||jsonb_build_object('openTime','bad-time')));
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 PERFORM fixture.assert((SELECT count(*) FROM psp_gold_archive.candles)=1 AND (SELECT count(*) FROM psp_market_archive.candles)=1,'closed valid/duplicate/invalid filtering failed');
 PERFORM fixture.assert((SELECT upstream_source FROM psp_gold_archive.candles)='not-reported','upstream invented');
 -- A new response attempts to rewrite a closed candle; old value must remain.
 UPDATE psp_gold_archive.collection_state SET pending_id=100,requested_at=now();
 UPDATE psp_market_archive.series SET pending_id=101,requested_at=now();
 PERFORM fixture.reply('XAUUSD',100,jsonb_build_array(b||'{"close":101}'));
 PERFORM fixture.reply('EURUSD',101,jsonb_build_array(b||'{"close":101}'));
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 PERFORM fixture.assert((SELECT close_price FROM psp_gold_archive.candles)=102 AND (SELECT close_price FROM psp_market_archive.candles)=102,'closed candle rewritten');
 -- Empty valid responses.
 UPDATE psp_gold_archive.collection_state SET pending_id=102,requested_at=now();
 UPDATE psp_market_archive.series SET pending_id=103,requested_at=now();
 PERFORM fixture.reply('XAUUSD',102,'[]');PERFORM fixture.reply('EURUSD',103,'[]');
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 PERFORM fixture.assert((SELECT inserted_last FROM psp_gold_archive.collection_state)=0 AND (SELECT last_status FROM psp_market_archive.series)='empty','empty response handling failed');
 -- Wrong series.
 UPDATE psp_gold_archive.collection_state SET pending_id=104,requested_at=now();
 UPDATE psp_market_archive.series SET pending_id=105,requested_at=now();
 PERFORM fixture.reply('EURUSD',104,jsonb_build_array(b));PERFORM fixture.reply('XAUUSD',105,jsonb_build_array(b));
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 PERFORM fixture.assert((SELECT last_status FROM psp_gold_archive.collection_state)='invalid-series' AND (SELECT last_status FROM psp_market_archive.series)='invalid-series','wrong series accepted');
 -- Failure, explicit timeout, rate limit and malformed body all remain non-destructive.
 FOR i IN 0..3 LOOP
  UPDATE psp_gold_archive.collection_state SET pending_id=110+i*2,requested_at=now();
  UPDATE psp_market_archive.series SET pending_id=111+i*2,requested_at=now();
  INSERT INTO net._http_response(id,status_code,timed_out,content)
  SELECT n,CASE i WHEN 0 THEN 503 WHEN 1 THEN 200 WHEN 2 THEN 429 ELSE 200 END,i=1,CASE WHEN i=3 THEN 'not-json' ELSE '{}' END FROM unnest(ARRAY[110+i*2,111+i*2]) n;
  PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
  PERFORM fixture.assert((SELECT last_status FROM psp_gold_archive.collection_state)='http-error' AND (SELECT last_status FROM psp_market_archive.series)='http-error','HTTP failure not handled');
 END LOOP;
 -- Missing delayed response after 10 minutes must recover to a new pending request.
 UPDATE psp_gold_archive.collection_state SET pending_id=200,requested_at=now()-interval '11 minutes';
 UPDATE psp_market_archive.series SET pending_id=201,requested_at=now()-interval '11 minutes';
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 SELECT pending_id INTO g FROM psp_gold_archive.collection_state;SELECT pending_id INTO m FROM psp_market_archive.series;
 PERFORM fixture.assert(g IS NOT NULL AND g<>200 AND m IS NOT NULL AND m<>201,'timeout did not requeue');
 PERFORM fixture.assert((SELECT last_status FROM psp_gold_archive.collection_state)='response-timeout' AND (SELECT last_status FROM psp_market_archive.series)='response-timeout','timeout status missing');
 PERFORM fixture.reply('XAUUSD',g,jsonb_build_array(fixture.bar(t+interval '1 minute')));
 PERFORM fixture.reply('EURUSD',m,jsonb_build_array(fixture.bar(t+interval '1 minute')));
 PERFORM psp_gold_archive.collect_tick();PERFORM psp_market_archive.collect_tick();
 PERFORM fixture.assert((SELECT count(*) FROM psp_gold_archive.candles)=2 AND (SELECT count(*) FROM psp_market_archive.candles)=2,'subsequent collection failed');
END$$;
-- Actual SQL transaction rollback on database failure. Fixture trigger injects failure,
-- not a change to production functions.
CREATE FUNCTION fixture.fail_write() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'fixture database interrupted';END$$;
CREATE TRIGGER fixture_fail BEFORE INSERT ON psp_gold_archive.candles FOR EACH ROW EXECUTE FUNCTION fixture.fail_write();
CREATE TRIGGER fixture_fail BEFORE INSERT ON psp_market_archive.candles FOR EACH ROW EXECUTE FUNCTION fixture.fail_write();
UPDATE psp_gold_archive.collection_state SET pending_id=300,requested_at=now();
UPDATE psp_market_archive.series SET pending_id=301,requested_at=now();
SELECT fixture.reply('XAUUSD',300,jsonb_build_array(fixture.bar(date_trunc('minute',now())-interval '2 days')));
SELECT fixture.reply('EURUSD',301,jsonb_build_array(fixture.bar(date_trunc('minute',now())-interval '2 days')));
DO $$BEGIN
 BEGIN PERFORM psp_gold_archive.collect_tick();RAISE EXCEPTION 'failure not injected';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'fixture database interrupted' THEN RAISE;END IF;END;
 BEGIN PERFORM psp_market_archive.collect_tick();RAISE EXCEPTION 'failure not injected';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'fixture database interrupted' THEN RAISE;END IF;END;
 PERFORM fixture.assert((SELECT pending_id FROM psp_gold_archive.collection_state)=300 AND (SELECT pending_id FROM psp_market_archive.series)=301,'pending state lost on rollback');
 PERFORM fixture.assert((SELECT count(*) FROM psp_gold_archive.candles)=2 AND (SELECT count(*) FROM psp_market_archive.candles)=2,'rollback lost data');
END$$;
DROP TRIGGER fixture_fail ON psp_gold_archive.candles;
DROP TRIGGER fixture_fail ON psp_market_archive.candles;
-- Simulate next scheduler session after interruption.
SELECT 'COLLECTOR_INTERRUPTION_REHEARSAL_PASS';
