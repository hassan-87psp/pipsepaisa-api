\set ON_ERROR_STOP on
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
\ir history-shadow-schema.sql
\ir ../supabase/history-phase01-gap-queue.sql
\ir ../supabase/history-phase01-import-state.sql
\ir ../supabase/history-central-backfill-queue.sql
\ir ../supabase/history-central-recovery-runtime.sql
INSERT INTO psp_history_v2.gaps(series_id,gap_start,gap_end,expected_opens,classification,calendar_evidence)
VALUES(1,'2024-01-01 UTC','2024-01-01 00:02 UTC',ARRAY['2024-01-01 UTC','2024-01-01 00:01 UTC']::timestamptz[],'confirmed','fixture');
DO $test$
DECLARE l jsonb; receipt jsonb; t uuid:=gen_random_uuid(); refused boolean:=false;
 payload jsonb:='[{"openTime":"2024-01-01T00:01:00Z","endTime":"2024-01-01T00:02:00Z","open":100,"high":102,"low":99,"close":101,"volume":2,"revision":"fixture"}]';
BEGIN
 IF psp_history_v2.claim_central_recovery(clock_timestamp(),t,ARRAY[2]::bigint[]) IS NOT NULL THEN RAISE EXCEPTION 'Outside scope';END IF;
 l:=psp_history_v2.claim_central_recovery(clock_timestamp(),t,ARRAY[1]::bigint[]);
 IF l IS NULL OR l->'series'->>'instrument'<>'XAUUSD' THEN RAISE EXCEPTION 'Claim failed';END IF;
 BEGIN PERFORM psp_history_v2.commit_central_recovery(1,gen_random_uuid(),clock_timestamp(),1,payload);EXCEPTION WHEN raise_exception THEN refused:=true;END;
 IF NOT refused THEN RAISE EXCEPTION 'Stale token accepted';END IF;
 refused:=false;
 BEGIN PERFORM psp_history_v2.commit_central_recovery(1,t,clock_timestamp(),1,jsonb_set(payload,'{0,high}','1'));EXCEPTION WHEN check_violation OR raise_exception THEN refused:=true;END;
 IF NOT refused OR (SELECT count(*) FROM psp_history_v2.import_jobs)<>0 THEN RAISE EXCEPTION 'Invalid import not rolled back';END IF;
 receipt:=psp_history_v2.commit_central_recovery(1,t,clock_timestamp(),1,payload);
 IF receipt->>'state'<>'recovered' OR receipt->>'covered'<>'2' THEN RAISE EXCEPTION 'Recovery not confirmed';END IF;
 IF (SELECT count(*) FROM psp_history_v2.candles WHERE series_id=1)<>2 THEN RAISE EXCEPTION 'Missing candle not stored';END IF;
 IF has_function_privilege('anon','psp_history_v2.commit_central_recovery(bigint,uuid,timestamptz,bigint,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'Recovery exposed';END IF;
END $test$;
SELECT 'ATOMIC_CENTRAL_RECOVERY_PASS';
