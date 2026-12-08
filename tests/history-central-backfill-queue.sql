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
 IF l IS NULL OR l->>'id'<>'1' OR l->'manifest'->>'instrument'<>'XAUUSD' OR (SELECT phase FROM psp_history_v2.backfill_jobs WHERE id=1)<>'downloading' THEN RAISE EXCEPTION 'Lease missing';END IF;
 IF psp_history_v2.claim_backfill(clock_timestamp(),gen_random_uuid()) IS NOT NULL THEN RAISE EXCEPTION 'Duplicate lease';END IF;
 BEGIN PERFORM psp_history_v2.settle_backfill(1,gen_random_uuid(),clock_timestamp(),'advance','2024-01-06 00:02 UTC',NULL,'fixture closure','{}',NULL,NULL);EXCEPTION WHEN raise_exception THEN blocked:=true;END;
 IF NOT blocked THEN RAISE EXCEPTION 'Stale lease accepted';END IF;
 blocked:=false;
 BEGIN PERFORM psp_history_v2.settle_backfill(1,t,clock_timestamp(),'advance','2024-01-06 00:02 UTC',NULL,'fixture session',ARRAY['2024-01-06 UTC']::timestamptz[],NULL,NULL);EXCEPTION WHEN raise_exception THEN blocked:=true;END;
 IF NOT blocked THEN RAISE EXCEPTION 'Missing candle advanced';END IF;
 PERFORM psp_history_v2.settle_backfill(1,t,clock_timestamp(),'advance','2024-01-06 00:02 UTC',NULL,'fixture closure','{}',NULL,NULL);
 SELECT * INTO j FROM psp_history_v2.backfill_jobs WHERE id=1;
 IF j.status<>'done' OR j.phase<>'completed' OR j.cursor_at<>j.target_end OR j.lease_token IS NOT NULL OR j.confirmed_closures<>2 OR j.last_successful_at IS NULL THEN RAISE EXCEPTION 'Completion not persisted';END IF;
 IF has_table_privilege('fixture_anon','psp_history_v2.backfill_jobs','SELECT') THEN RAISE EXCEPTION 'Queue exposed';END IF;
END $$;
INSERT INTO psp_history_v2.candles(series_id,open_time,end_time,open_price,high_price,low_price,close_price,volume,is_closed,is_incomplete,source_revision)
VALUES(1,'2024-01-06 00:02 UTC','2024-01-06 00:03 UTC',100,101,99,100,1,true,false,'fixture');
INSERT INTO psp_history_v2.import_jobs(series_id,dataset_sha256,expected_rows,processed_rows,state,finished_at,inserted_rows)
VALUES(1,repeat('a',64),1,1,'committed',clock_timestamp(),1);
INSERT INTO psp_history_v2.backfill_jobs(series_id,revision,start_at,cursor_at,target_end,page_slots,enabled)
VALUES(1,'counted','2024-01-06 00:02 UTC','2024-01-06 00:02 UTC','2024-01-06 00:03 UTC',1,true);
DO $$
DECLARE l jsonb;t uuid:=gen_random_uuid();j psp_history_v2.backfill_jobs%ROWTYPE;rejected boolean:=false;
BEGIN
 l:=psp_history_v2.claim_backfill(clock_timestamp(),t);
 IF l->>'id'<>'2' THEN RAISE EXCEPTION 'Counted job not claimed';END IF;
 PERFORM psp_history_v2.mark_backfill_phase(2,t,clock_timestamp(),'validating');
 PERFORM psp_history_v2.mark_backfill_phase(2,t,clock_timestamp(),'ready-for-import');
 PERFORM psp_history_v2.mark_backfill_phase(2,t,clock_timestamp(),'importing');
 BEGIN PERFORM psp_history_v2.settle_backfill(2,t,clock_timestamp(),'advance','2024-01-06 00:03 UTC',NULL,'fixture session',ARRAY['2024-01-06 00:02 UTC']::timestamptz[],1,NULL,2);EXCEPTION WHEN OTHERS THEN rejected:=true;END;
 IF NOT rejected THEN RAISE EXCEPTION 'Unproved downloaded count accepted';END IF;
 PERFORM psp_history_v2.settle_backfill(2,t,clock_timestamp(),'advance','2024-01-06 00:03 UTC',NULL,'fixture session',ARRAY['2024-01-06 00:02 UTC']::timestamptz[],1,NULL,1);
 SELECT * INTO j FROM psp_history_v2.backfill_jobs WHERE id=2;
 IF j.status<>'done' OR j.phase<>'completed' OR j.downloaded_rows<>1 OR j.validated_rows<>1 OR j.imported_rows<>1 OR j.duplicate_rows<>0 OR j.cursor_at<>j.target_end THEN RAISE EXCEPTION 'Verified checkpoint counts not persisted';END IF;
END $$;
INSERT INTO psp_history_v2.backfill_jobs(series_id,revision,start_at,cursor_at,target_end,page_slots,enabled,status,attempts,lease_token,lease_until)
VALUES(1,'expired','2024-01-07 UTC','2024-01-07 UTC','2024-01-07 00:02 UTC',2,true,'leased',8,gen_random_uuid(),clock_timestamp()-interval '1 second');
DO $$BEGIN
 PERFORM psp_history_v2.claim_backfill(clock_timestamp(),gen_random_uuid());
 IF NOT EXISTS(SELECT 1 FROM psp_history_v2.backfill_jobs WHERE revision='expired' AND status='blocked' AND last_code='final-lease-expired' AND cursor_at=start_at AND lease_token IS NULL) THEN RAISE EXCEPTION 'Expired final attempt not retired';END IF;
END$$;
SELECT 'CENTRAL_BACKFILL_QUEUE_ACCEPTANCE_PASS';

DO $provider_test$
DECLARE first_delay integer; second_delay integer; refused boolean:=false;
BEGIN
 first_delay:=psp_history_v2.reserve_provider_request('fixture-a',60000);
 second_delay:=psp_history_v2.reserve_provider_request('fixture-a',1000);
 IF first_delay<>0 OR second_delay NOT BETWEEN 1 AND 60000 THEN RAISE EXCEPTION 'Shared provider interval bypassed'; END IF;
 IF psp_history_v2.reserve_provider_request('fixture-b',1000)<>0 THEN RAISE EXCEPTION 'Independent provider blocked'; END IF;
 BEGIN PERFORM psp_history_v2.reserve_provider_request('unapproved',1000); EXCEPTION WHEN raise_exception THEN refused:=true; END;
 IF NOT refused OR has_function_privilege('anon','psp_history_v2.reserve_provider_request(text,integer)','EXECUTE') OR has_table_privilege('authenticated','psp_history_v2.provider_request_gate','SELECT') THEN RAISE EXCEPTION 'Provider gate exposed or unapproved'; END IF;
END;
$provider_test$;
SELECT 'PERSISTENT_PROVIDER_ADMISSION_PASS';

DO $cooldown_test$
BEGIN
 IF NOT psp_history_v2.defer_provider_request('fixture-a',120000) THEN RAISE EXCEPTION 'Cooldown not recorded'; END IF;
 PERFORM psp_history_v2.defer_provider_request('fixture-a',1000);
 IF (SELECT cooldown_until<clock_timestamp()+interval '110 seconds' FROM psp_history_v2.provider_request_gate WHERE provider_id='fixture-a') OR psp_history_v2.reserve_provider_request('fixture-a',1000)<>60000 THEN RAISE EXCEPTION 'Cooldown shortened or bypassed'; END IF;
 IF has_function_privilege('anon','psp_history_v2.defer_provider_request(text,bigint)','EXECUTE') THEN RAISE EXCEPTION 'Cooldown exposed'; END IF;
END;
$cooldown_test$;
SELECT 'PERSISTENT_PROVIDER_COOLDOWN_PASS';
