\set ON_ERROR_STOP on
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
\ir history-shadow-schema.sql
\ir ../supabase/history-phase01-gap-queue.sql
\ir ../supabase/history-phase01-import-state.sql
\ir ../supabase/history-central-backfill-queue.sql
INSERT INTO psp_history_v2.backfill_jobs(series_id,revision,start_at,cursor_at,target_end,page_slots)
VALUES(1,'fixture','2024-01-06 UTC','2024-01-06 UTC','2024-01-06 00:02 UTC',2);
DO $$
DECLARE l jsonb; t uuid:=gen_random_uuid(); blocked boolean:=false; j psp_history_v2.backfill_jobs%ROWTYPE;
BEGIN
 IF psp_history_v2.claim_backfill(clock_timestamp(),t) IS NOT NULL THEN RAISE EXCEPTION 'Disabled job claimed';END IF;
 UPDATE psp_history_v2.backfill_jobs SET enabled=true;
 l:=psp_history_v2.claim_backfill(clock_timestamp(),t);
 IF l IS NULL OR l->>'id'<>'1' OR l->'manifest'->>'instrument'<>'XAUUSD' THEN RAISE EXCEPTION 'Lease missing';END IF;
 IF psp_history_v2.claim_backfill(clock_timestamp(),gen_random_uuid()) IS NOT NULL THEN RAISE EXCEPTION 'Duplicate lease';END IF;
 BEGIN PERFORM psp_history_v2.settle_backfill(1,gen_random_uuid(),clock_timestamp(),'advance','2024-01-06 00:02 UTC',NULL,'fixture closure','{}',NULL,NULL);EXCEPTION WHEN raise_exception THEN blocked:=true;END;
 IF NOT blocked THEN RAISE EXCEPTION 'Stale lease accepted';END IF;
 blocked:=false;
 BEGIN PERFORM psp_history_v2.settle_backfill(1,t,clock_timestamp(),'advance','2024-01-06 00:02 UTC',NULL,'fixture session',ARRAY['2024-01-06 UTC']::timestamptz[],NULL,NULL);EXCEPTION WHEN raise_exception THEN blocked:=true;END;
 IF NOT blocked THEN RAISE EXCEPTION 'Missing candle advanced';END IF;
 PERFORM psp_history_v2.settle_backfill(1,t,clock_timestamp(),'advance','2024-01-06 00:02 UTC',NULL,'fixture closure','{}',NULL,NULL);
 SELECT * INTO j FROM psp_history_v2.backfill_jobs WHERE id=1;
 IF j.status<>'done' OR j.cursor_at<>j.target_end OR j.lease_token IS NOT NULL THEN RAISE EXCEPTION 'Completion not persisted';END IF;
 IF has_table_privilege('fixture_anon','psp_history_v2.backfill_jobs','SELECT') THEN RAISE EXCEPTION 'Queue exposed';END IF;
END $$;
SELECT 'CENTRAL_BACKFILL_QUEUE_ACCEPTANCE_PASS';
