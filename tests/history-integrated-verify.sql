\set ON_ERROR_STOP on
DO $$BEGIN IF current_database() NOT IN ('history_fixture','history_restore_fixture') THEN RAISE EXCEPTION 'Fixture only';END IF;END$$;
SELECT fixture.assert((SELECT count(*) FROM psp_gold_archive.candles)=1 AND (SELECT count(*) FROM psp_market_archive.candles)=1,'legacy records not preserved');
SELECT fixture.assert((SELECT close_price FROM psp_gold_archive.candles)=102 AND (SELECT close_price FROM psp_market_archive.candles)=102,'legacy prices changed');
SELECT fixture.assert((SELECT count(*) FROM psp_history_deploy.applied)=8,'migration ledger incomplete');
SELECT fixture.assert(to_regclass('psp_history_v2.series') IS NOT NULL AND to_regclass('psp_history_v2.candles') IS NOT NULL AND to_regclass('psp_history_v2.backfill_jobs') IS NOT NULL AND to_regclass('psp_history_v2.backfill_enrollment') IS NOT NULL,'central tables missing');
SELECT fixture.assert(to_regprocedure('psp_history_v2.claim_central_recovery(timestamptz,uuid,bigint[])') IS NOT NULL AND to_regprocedure('psp_history_v2.enroll_backfill(bigint,text,timestamptz,timestamptz,integer,text,text,timestamptz,timestamptz)') IS NOT NULL,'central functions missing');
SELECT fixture.assert((SELECT indisvalid AND indisready FROM pg_index WHERE indexrelid='psp_history_v2.candles_pkey'::regclass) AND (SELECT indisvalid AND indisready FROM pg_index WHERE indexrelid='psp_history_v2.backfill_jobs_due_idx'::regclass),'central indexes invalid');
SELECT fixture.assert((SELECT count(*) FROM psp_history_v2.backfill_jobs WHERE enabled)=0,'central acquisition enabled');
SELECT fixture.assert(NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('psp_history_v2','psp_history_admin','psp_history_deploy') AND c.relkind='r' AND (NOT c.relrowsecurity OR has_table_privilege('anon',c.oid,'SELECT') OR has_table_privilege('authenticated',c.oid,'SELECT'))),'private tables exposed');
SELECT fixture.assert(NOT has_function_privilege('anon','public.psp_history_coverage_v1()','EXECUTE'),'anon coverage callable');
SELECT fixture.assert(NOT has_schema_privilege('anon','psp_history_v2','USAGE') AND NOT has_schema_privilege('authenticated','psp_history_v2','USAGE') AND NOT has_function_privilege('anon','psp_history_v2.enroll_backfill(bigint,text,timestamptz,timestamptz,integer,text,text,timestamptz,timestamptz)','EXECUTE'),'central runtime exposed');
SELECT set_config('fixture.import_counts',(SELECT jsonb_build_object('state','registry-present','staging',count(*) FILTER(WHERE state='staging'),'committed',count(*) FILTER(WHERE state='committed'),'cancelled',count(*) FILTER(WHERE state='cancelled'))::text FROM psp_history_v2.import_jobs),false);
-- Refresh the restored snapshot before testing current import counts.
UPDATE psp_history_admin.coverage_snapshot SET captured_at=clock_timestamp()-interval '61 seconds';
SET ROLE authenticated;
SELECT set_config('fixture.uid','11111111-1111-4111-8111-111111111111',false);
SELECT set_config('fixture.owner','no',false);
DO $$DECLARE denied boolean:=false;BEGIN
 BEGIN PERFORM public.psp_history_coverage_v1();EXCEPTION WHEN insufficient_privilege THEN denied:=true;END;
 IF NOT denied THEN RAISE EXCEPTION 'non-owner accepted';END IF;
END$$;
SELECT set_config('fixture.owner','yes',false);
DO $$DECLARE p jsonb;BEGIN
 p:=public.psp_history_coverage_v1();
 IF (p->>'total')::integer<>2 OR p->'recovery'->>'state'<>'registry-present' THEN RAISE EXCEPTION 'coverage incompatible';END IF;
 IF p->'imports' IS DISTINCT FROM current_setting('fixture.import_counts')::jsonb THEN RAISE EXCEPTION 'import registry aggregate mismatch'; END IF;
END$$;
RESET ROLE;
SELECT 'INTEGRATED_LEGACY_RLS_COVERAGE_PASS';
