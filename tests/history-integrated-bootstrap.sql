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
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('fixture.uid',true),'')::uuid$$;
CREATE SCHEMA psp_chart_security;
CREATE FUNCTION psp_chart_security.is_owner_session() RETURNS boolean LANGUAGE sql STABLE AS $$SELECT coalesce(current_setting('fixture.owner',true)='yes',false)$$;
INSERT INTO psp_gold_archive.candles(interval_key,open_time,open_price,high_price,low_price,close_price) VALUES('1m','2024-01-01 UTC',100,103,99,102);
INSERT INTO psp_market_archive.candles(symbol,interval_key,open_time,open_price,high_price,low_price,close_price,upstream_source) VALUES('EURUSD','1m','2024-01-01 UTC',100,103,99,102,'not-reported');
CREATE SCHEMA psp_history_deploy;
REVOKE ALL ON SCHEMA psp_history_deploy FROM PUBLIC,anon,authenticated;
CREATE TABLE psp_history_deploy.applied(name text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE psp_history_deploy.applied ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON psp_history_deploy.applied FROM PUBLIC,anon,authenticated;
