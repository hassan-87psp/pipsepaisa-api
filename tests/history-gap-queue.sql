\set ON_ERROR_STOP on
\ir history-shadow-schema.sql
\ir ../supabase/history-phase01-gap-queue.sql
INSERT INTO psp_history_v2.gaps(series_id,gap_start,gap_end,expected_opens,classification,calendar_evidence) VALUES
(1,'2024-01-01 00:00 UTC','2024-01-01 00:02 UTC',ARRAY['2024-01-01 00:00 UTC','2024-01-01 00:01 UTC']::timestamptz[],'confirmed','fixture-calendar'),
(1,'2024-01-01 00:01 UTC','2024-01-01 00:03 UTC',ARRAY['2024-01-01 00:01 UTC','2024-01-01 00:02 UTC']::timestamptz[],'confirmed','fixture-calendar'),
(3,'2024-01-02 UTC','2024-01-03 UTC','{}','unknown-session','unverified'),
(1,'2024-01-06 UTC','2024-01-07 UTC','{}','weekend','fixture-calendar');
DO $$
DECLARE g psp_history_v2.gaps%ROWTYPE; other psp_history_v2.gaps%ROWTYPE; t uuid:=gen_random_uuid(); nextt uuid:=gen_random_uuid(); rejected boolean:=false;
BEGIN
 SELECT * INTO g FROM psp_history_v2.claim_gap(clock_timestamp(),t);
 IF g.id<>1 OR g.attempts<>1 OR g.covered_count<>1 THEN RAISE EXCEPTION 'Claim or baseline invalid';END IF;
 SELECT * INTO other FROM psp_history_v2.claim_gap(clock_timestamp(),gen_random_uuid());
 IF other.id IS NOT NULL THEN RAISE EXCEPTION 'Overlapping lease accepted';END IF;
 BEGIN PERFORM psp_history_v2.finish_gap(g.id,gen_random_uuid(),clock_timestamp(),'returned');EXCEPTION WHEN raise_exception THEN rejected:=true;END;
 IF NOT rejected THEN RAISE EXCEPTION 'Stale lease accepted';END IF;
 SELECT * INTO g FROM psp_history_v2.finish_gap(g.id,t,clock_timestamp(),'rate-limit','fixture-429');
 IF g.status<>'retry' OR g.next_attempt<clock_timestamp()+interval '119 seconds' THEN RAISE EXCEPTION 'Retry/backoff failed';END IF;
 UPDATE psp_history_v2.gaps SET next_attempt=clock_timestamp()-interval '1 second' WHERE id=1;
 SELECT * INTO g FROM psp_history_v2.claim_gap(clock_timestamp(),nextt);
 IF g.id<>1 OR g.attempts<>2 THEN RAISE EXCEPTION 'Retry lease failed';END IF;
 INSERT INTO psp_history_v2.candles(series_id,open_time,end_time,open_price,high_price,low_price,close_price,volume,is_closed,is_incomplete,source_revision,collected_at)
 VALUES (1,'2024-01-01 00:01 UTC','2024-01-01 00:02 UTC',100,102,99,101,2,true,false,'fixture','2025-01-01 UTC');
 SELECT * INTO g FROM psp_history_v2.finish_gap(g.id,nextt,clock_timestamp(),'returned');
 IF g.status<>'recovered' OR g.covered_count<>2 THEN RAISE EXCEPTION 'Actual coverage verification failed';END IF;
 t:=gen_random_uuid();
 SELECT * INTO g FROM psp_history_v2.claim_gap(clock_timestamp(),t);
 IF g.id<>2 THEN RAISE EXCEPTION 'Second eligible gap not claimed';END IF;
 SELECT * INTO g FROM psp_history_v2.finish_gap(g.id,t,clock_timestamp(),'permanent','fixture-entitlement');
 IF g.status<>'terminal' OR g.classification<>'permanently-unavailable' THEN RAISE EXCEPTION 'Permanent failure not retired';END IF;
 SELECT * INTO other FROM psp_history_v2.claim_gap(clock_timestamp(),gen_random_uuid());
 IF other.id IS NOT NULL THEN RAISE EXCEPTION 'Closure or unknown session unexpectedly claimed';END IF;
 IF (SELECT count(*) FROM psp_history_v2.gap_attempts)<>3 THEN RAISE EXCEPTION 'Attempt history missing';END IF;
 IF NOT (SELECT bool_and(relrowsecurity) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='psp_history_v2' AND c.relname IN ('gaps','gap_attempts')) THEN RAISE EXCEPTION 'RLS missing';END IF;
END $$;
SELECT 'PERSISTENT_GAP_QUEUE_ACCEPTANCE_PASS';
