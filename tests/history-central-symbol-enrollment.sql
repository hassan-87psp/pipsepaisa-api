\set ON_ERROR_STOP on
\ir history-central-backfill-queue.sql
\ir ../supabase/history-central-symbol-enrollment.sql
DO $test$
DECLARE a jsonb;b jsonb;rejected boolean:=false;
BEGIN
 a:=psp_history_v2.enroll_backfill(2,'fixture','2024-02-01 UTC','2024-02-02 UTC',1000,'SYNTHETIC ONLY','fixture availability','2024-01-01 UTC','2024-03-01 UTC');
 b:=psp_history_v2.enroll_backfill(2,'fixture','2024-02-01 UTC','2024-02-02 UTC',1000,'SYNTHETIC ONLY','fixture availability','2024-01-01 UTC','2024-03-01 UTC');
 IF a->>'id' IS DISTINCT FROM b->>'id' OR a->>'enabled'<>'false' THEN RAISE EXCEPTION 'Enrollment replay failed';END IF;
 BEGIN PERFORM psp_history_v2.enroll_backfill(2,'fixture','2024-02-01 01:00 UTC','2024-02-03 UTC',1000,'SYNTHETIC ONLY','fixture availability','2024-01-01 UTC','2024-03-01 UTC');EXCEPTION WHEN raise_exception THEN rejected:=true;END;
 IF NOT rejected THEN RAISE EXCEPTION 'Overlapping enrollment accepted';END IF;
 rejected:=false;
 BEGIN PERFORM psp_history_v2.enroll_backfill(3,'fixture','2024-02-01 UTC','2024-02-02 UTC',1000,'SYNTHETIC ONLY','fixture availability','2024-01-01 UTC','2024-03-01 UTC');EXCEPTION WHEN raise_exception THEN rejected:=true;END;
 IF NOT rejected THEN RAISE EXCEPTION 'Unapproved source enrolled';END IF;
END $test$;
SELECT 'CENTRAL_SYMBOL_ENROLLMENT_PASS';
