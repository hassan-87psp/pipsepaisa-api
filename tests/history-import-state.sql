\set ON_ERROR_STOP on
-- Fixture-only transactions. No provider data or live connections.
DO $$
DECLARE s bigint; bad bigint; daily bigint; j bigint;k bigint;v jsonb;w jsonb;bad_batch jsonb;failed boolean; result psp_history_v2.import_jobs%ROWTYPE;
BEGIN
 INSERT INTO psp_history_v2.series(collection_provider,upstream_source,instrument,source_symbol,timeframe,price_basis,source_timezone,volume_type,calendar_id,origin,rights_state,rights_evidence_ref) VALUES('fixture','fixture-source','XAUUSD','XAUUSD','M1','bid','UTC','none','fixture-calendar','native','approved','fixture-only') RETURNING id INTO s;
 INSERT INTO psp_history_v2.series(collection_provider,upstream_source,instrument,source_symbol,timeframe,price_basis,source_timezone,volume_type,calendar_id,origin) VALUES('fixture','unknown','XAUUSD','XAUUSD','M1','unknown','UTC','none','unknown','native') RETURNING id INTO bad;
 failed:=false;BEGIN PERFORM psp_history_v2.start_import(bad,repeat('1',64),1);EXCEPTION WHEN raise_exception THEN failed:=true;END;PERFORM fixture.assert(failed,'unapproved import accepted');
 j:=(psp_history_v2.start_import(s,repeat('a',64),3)).id;
 v:=jsonb_build_object('openTime','2024-01-01T00:00:00Z','endTime','2024-01-01T00:01:00Z','open',100,'high',103,'low',99,'close',102,'volume',NULL,'revision','fixture');
 w:=v||'{"openTime":"2024-01-01T00:01:00Z","endTime":"2024-01-01T00:02:00Z"}';
 result:=psp_history_v2.append_import(j,0,jsonb_build_array(v));
 PERFORM fixture.assert(result.processed_rows=1,'first batch');
 result:=psp_history_v2.append_import(j,0,jsonb_build_array(v));
 PERFORM fixture.assert(result.processed_rows=1,'replay not idempotent');
 failed:=false;BEGIN PERFORM psp_history_v2.append_import(j,0,jsonb_build_array(v||'{"close":101}'));EXCEPTION WHEN raise_exception THEN failed:=true;END;PERFORM fixture.assert(failed,'conflicting replay accepted');
 bad_batch:=jsonb_build_array(w,v||'{"close":101}');
 failed:=false;BEGIN PERFORM psp_history_v2.append_import(j,1,bad_batch);EXCEPTION WHEN raise_exception THEN failed:=true;END;
 PERFORM fixture.assert(failed AND (SELECT count(*) FROM psp_history_v2.import_stage WHERE job_id=j)=1 AND (SELECT processed_rows FROM psp_history_v2.import_jobs WHERE id=j)=1,'batch rollback failed');
 PERFORM fixture.assert((SELECT count(*) FROM psp_history_v2.candles WHERE series_id=s)=0,'partial stage published');
 result:=psp_history_v2.append_import(j,1,jsonb_build_array(w,v));PERFORM fixture.assert(result.processed_rows=3,'resume failed');
 result:=psp_history_v2.finish_import(j);PERFORM fixture.assert(result.state='committed' AND result.inserted_rows=2,'finalization incorrect');
 result:=psp_history_v2.finish_import(j);PERFORM fixture.assert(result.inserted_rows=2 AND (SELECT count(*) FROM psp_history_v2.candles WHERE series_id=s)=2,'finalization replay');
 k:=(psp_history_v2.start_import(s,repeat('b',64),1)).id;
 PERFORM psp_history_v2.append_import(k,0,jsonb_build_array(v||'{"close":101}'));
 failed:=false;BEGIN PERFORM psp_history_v2.finish_import(k);EXCEPTION WHEN raise_exception THEN failed:=true;END;PERFORM fixture.assert(failed AND (SELECT count(*) FROM psp_history_v2.candles WHERE series_id=s)=2,'closed conflict overwrite');
 PERFORM psp_history_v2.cancel_import(k);PERFORM fixture.assert((SELECT count(*) FROM psp_history_v2.import_stage WHERE job_id=k)=0,'cancellation failed');
 k:=(psp_history_v2.start_import(s,repeat('c',64),1)).id;
 UPDATE psp_history_v2.series SET rights_state='revoked' WHERE id=s;
 failed:=false;BEGIN PERFORM psp_history_v2.append_import(k,0,jsonb_build_array(v));EXCEPTION WHEN raise_exception THEN failed:=true;END;PERFORM fixture.assert(failed,'revoked rights accepted');
 PERFORM psp_history_v2.cancel_import(k);
 INSERT INTO psp_history_v2.series(collection_provider,upstream_source,instrument,source_symbol,timeframe,price_basis,source_timezone,volume_type,calendar_id,origin,rights_state,rights_evidence_ref) VALUES('fixture','fixture-source','XAUUSD','XAUUSD','D1','bid','UTC','none','fixture-calendar','native','approved','fixture-only') RETURNING id INTO daily;
 k:=(psp_history_v2.start_import(daily,repeat('d',64),1)).id;
 PERFORM psp_history_v2.append_import(k,0,jsonb_build_array(v||'{"openTime":"2000-01-01T00:00:00Z","endTime":"2000-01-02T00:00:00Z"}'));
 result:=psp_history_v2.finish_import(k);
 PERFORM fixture.assert(result.state='committed' AND result.inserted_rows=1 AND (SELECT min(open_time) FROM psp_history_v2.candles WHERE series_id=daily)='2000-01-01 UTC'::timestamptz,'native D1 boundary import failed');
END$$;
SELECT 'PRIVATE_IMPORT_TRANSACTION_REHEARSAL_PASS';
