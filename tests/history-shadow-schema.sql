-- ISOLATED fixture database only. Never run against production.
\set ON_ERROR_STOP on
CREATE SCHEMA psp_gold_archive;
CREATE SCHEMA psp_market_archive;
CREATE TABLE psp_gold_archive.candles(interval_key text,open_time timestamptz,upstream_source text,PRIMARY KEY(interval_key,open_time));
CREATE TABLE psp_market_archive.candles(symbol text,interval_key text,open_time timestamptz,upstream_source text,PRIMARY KEY(symbol,interval_key,open_time));
INSERT INTO psp_gold_archive.candles VALUES ('1m','2024-01-01 UTC','not-reported');
INSERT INTO psp_market_archive.candles VALUES ('EURUSD','1m','2024-01-01 UTC','not-reported');
CREATE ROLE fixture_anon;
CREATE ROLE fixture_authenticated;
\ir ../supabase/history-phase01-shadow-schema.sql
INSERT INTO psp_history_v2.series(collection_provider,upstream_source,instrument,source_symbol,timeframe,price_basis,source_timezone,volume_type,calendar_id,origin,rights_state,rights_evidence_ref)
VALUES ('fixture-a','fixture-source','XAUUSD','XAUUSD','M1','bid','UTC','tick','fixture-only','native','approved','SYNTHETIC ONLY'),
('fixture-b','fixture-source','XAUUSD','XAUUSD','M1','bid','UTC','tick','fixture-only','native','approved','SYNTHETIC ONLY'),
('fixture-a','not-reported','XAUUSD','XAUUSD','M1','unknown','unknown','unknown','unknown','native','unverified',NULL);
INSERT INTO psp_history_v2.candles(series_id,open_time,end_time,open_price,high_price,low_price,close_price,volume,is_closed,is_incomplete,source_revision,collected_at)
VALUES (1,'2024-01-01 UTC','2024-01-01 00:01 UTC',100,102,99,101,2,true,false,'fixture','2025-01-01 UTC'),
(2,'2024-01-01 UTC','2024-01-01 00:01 UTC',200,202,199,201,2,true,false,'fixture','2025-01-01 UTC');
DO $$
DECLARE blocked boolean;
BEGIN
 IF (SELECT count(*) FROM psp_history_v2.candles)<>2 THEN RAISE EXCEPTION 'Provider isolation failed'; END IF;
 IF (SELECT count(*) FROM psp_gold_archive.candles WHERE upstream_source='not-reported')<>1 OR (SELECT count(*) FROM psp_market_archive.candles WHERE upstream_source='not-reported')<>1 THEN RAISE EXCEPTION 'Legacy data mutated'; END IF;
 blocked:=false;BEGIN INSERT INTO psp_history_v2.candles SELECT * FROM psp_history_v2.candles WHERE series_id=1;EXCEPTION WHEN unique_violation THEN blocked:=true;END;
 IF NOT blocked THEN RAISE EXCEPTION 'Duplicate accepted';END IF;
 blocked:=false;BEGIN UPDATE psp_history_v2.candles SET close_price=100 WHERE series_id=1;EXCEPTION WHEN raise_exception THEN blocked:=true;END;
 IF NOT blocked THEN RAISE EXCEPTION 'Closed overwrite accepted';END IF;
 blocked:=false;BEGIN INSERT INTO psp_history_v2.candles SELECT 3,open_time,end_time,open_price,high_price,low_price,close_price,NULL,is_closed,is_incomplete,source_revision,collected_at FROM psp_history_v2.candles WHERE series_id=1;EXCEPTION WHEN raise_exception THEN blocked:=true;END;
 IF NOT blocked THEN RAISE EXCEPTION 'Unapproved source accepted';END IF;
 blocked:=false;BEGIN UPDATE psp_history_v2.series SET upstream_source='guessed' WHERE id=3;EXCEPTION WHEN raise_exception THEN blocked:=true;END;
 IF NOT blocked THEN RAISE EXCEPTION 'Legacy source relabel accepted';END IF;
 blocked:=false;BEGIN INSERT INTO psp_history_v2.candles VALUES(1,'2024-01-02 UTC','2024-01-02 00:01 UTC','NaN',102,99,101,2,true,false,'fixture','2025-01-01 UTC');EXCEPTION WHEN check_violation THEN blocked:=true;END;
 IF NOT blocked THEN RAISE EXCEPTION 'NaN accepted';END IF;
 IF has_schema_privilege('fixture_anon','psp_history_v2','USAGE') OR has_schema_privilege('fixture_authenticated','psp_history_v2','USAGE') THEN RAISE EXCEPTION 'Schema exposed';END IF;
 IF NOT (SELECT bool_and(relrowsecurity) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='psp_history_v2' AND c.relname IN ('candles','series')) THEN RAISE EXCEPTION 'RLS disabled';END IF;
END $$;
-- Demonstrate rollback of a transaction without changing the legacy tables.
BEGIN;
INSERT INTO psp_gold_archive.candles VALUES('1m','2024-01-02 UTC','not-reported');
ROLLBACK;
DO $$BEGIN IF (SELECT count(*) FROM psp_gold_archive.candles)<>1 THEN RAISE EXCEPTION 'Rollback failure';END IF;END$$;
SELECT 'SHADOW_SCHEMA_INTEGRITY_PASS' AS acceptance;
