-- Candidate only. Run after shadow, gap and import-state migrations in isolated restore.
BEGIN;
-- Persistent checkpoint on the existing series; no parallel recovery queue.
ALTER TABLE psp_history_v2.series ADD COLUMN recovery_scan_start timestamptz,
 ADD COLUMN recovery_scan_cursor timestamptz, ADD COLUMN recovery_scan_evidence text,
 ADD COLUMN recovery_scan_at timestamptz,
 ADD CONSTRAINT recovery_scan_checkpoint CHECK(
 (recovery_scan_start IS NULL AND recovery_scan_cursor IS NULL AND recovery_scan_evidence IS NULL AND recovery_scan_at IS NULL)
 OR (recovery_scan_start IS NOT NULL AND recovery_scan_cursor IS NOT NULL AND recovery_scan_evidence IS NOT NULL AND recovery_scan_at IS NOT NULL
 AND isfinite(recovery_scan_start) AND isfinite(recovery_scan_cursor) AND recovery_scan_cursor>=recovery_scan_start));
CREATE FUNCTION psp_history_v2.scan_central_gap(p_series bigint,p_floor timestamptz,p_start timestamptz,p_end timestamptz,p_expected jsonb,p_evidence text,p_rights text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $scan_gap$
DECLARE s psp_history_v2.series%ROWTYPE; w integer; opens timestamptz[]; n integer; g psp_history_v2.gaps%ROWTYPE;
BEGIN
 IF p_floor IS NULL OR p_start IS NULL OR p_end IS NULL OR NOT isfinite(p_floor) OR NOT isfinite(p_start) OR NOT isfinite(p_end)
 OR p_floor<'2000-01-01 UTC' OR p_start<p_floor OR p_end<=p_start OR p_end>clock_timestamp()
 OR jsonb_typeof(p_expected) IS DISTINCT FROM 'array' OR jsonb_array_length(p_expected)>1000
 OR p_evidence IS NULL OR length(btrim(p_evidence)) NOT BETWEEN 1 AND 240 THEN RAISE EXCEPTION 'Invalid gap scan window'; END IF;
 SELECT * INTO STRICT s FROM psp_history_v2.series WHERE id=p_series FOR UPDATE;
 IF s.rights_state<>'approved' OR s.rights_evidence_ref IS DISTINCT FROM p_rights OR s.origin<>'native' OR s.source_timezone<>'UTC' OR s.calendar_id='unknown' THEN RAISE EXCEPTION 'Scan source not approved'; END IF;
 w:=psp_history_v2.backfill_width(s.timeframe);
 IF w IS NULL OR mod(extract(epoch FROM p_floor),w)<>0 OR mod(extract(epoch FROM p_start),w)<>0 OR mod(extract(epoch FROM p_end),w)<>0 OR extract(epoch FROM p_end-p_start)>w*1000 THEN RAISE EXCEPTION 'Unaligned gap scan'; END IF;
 IF s.recovery_scan_cursor IS NOT NULL AND (s.recovery_scan_cursor<>p_end OR s.recovery_scan_start<>p_floor) THEN RETURN jsonb_build_object('state','stale-checkpoint'); END IF;
 SELECT coalesce(array_agg(value::timestamptz ORDER BY ord),'{}'::timestamptz[]) INTO opens FROM jsonb_array_elements_text(p_expected) WITH ORDINALITY AS e(value,ord);
 IF EXISTS(SELECT 1 FROM unnest(opens) WITH ORDINALITY AS e(t,i) WHERE t IS NULL OR NOT isfinite(t) OR t<p_start OR t>=p_end OR mod(extract(epoch FROM t),w)<>0 OR (i>1 AND t<=opens[(i-1)::integer])) THEN RAISE EXCEPTION 'Invalid expected scan opens'; END IF;
 SELECT count(*) INTO n FROM unnest(opens) e(t) WHERE NOT EXISTS(SELECT 1 FROM psp_history_v2.candles c WHERE c.series_id=p_series AND c.open_time=e.t AND c.is_closed AND NOT c.is_incomplete);
 IF n>0 OR cardinality(opens)=0 THEN
  INSERT INTO psp_history_v2.gaps(series_id,gap_start,gap_end,expected_opens,classification,status,calendar_evidence,covered_count)
  VALUES(p_series,p_start,p_end,opens,CASE WHEN n>0 THEN 'confirmed' ELSE 'scheduled-closure' END,CASE WHEN n>0 THEN 'pending' ELSE 'terminal' END,p_evidence,cardinality(opens)-n)
  ON CONFLICT(series_id,gap_start,gap_end) DO NOTHING;
  SELECT * INTO STRICT g FROM psp_history_v2.gaps WHERE series_id=p_series AND gap_start=p_start AND gap_end=p_end;
  IF g.expected_opens IS DISTINCT FROM opens OR g.calendar_evidence<>p_evidence OR (n>0 AND g.classification NOT IN ('confirmed','provider-outage','permanently-unavailable')) OR (cardinality(opens)=0 AND g.classification NOT IN ('scheduled-closure','weekend','holiday')) THEN RAISE EXCEPTION 'Conflicting gap evidence'; END IF;
 END IF;
 UPDATE psp_history_v2.series SET recovery_scan_start=p_floor,recovery_scan_cursor=p_start,recovery_scan_evidence=p_evidence,recovery_scan_at=clock_timestamp() WHERE id=p_series;
 RETURN jsonb_build_object('state','scanned','expected',cardinality(opens),'missing',n,'closure',cardinality(opens)=0,'cursor',(extract(epoch FROM p_start)*1000)::bigint);
END;
$scan_gap$;
REVOKE ALL ON FUNCTION psp_history_v2.scan_central_gap(bigint,timestamptz,timestamptz,timestamptz,jsonb,text,text) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION psp_history_v2.claim_central_recovery(p_now timestamptz,p_token uuid,p_series bigint[]) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE g psp_history_v2.gaps%ROWTYPE; s psp_history_v2.series%ROWTYPE; n integer;
BEGIN
 IF p_now IS NULL OR p_token IS NULL OR abs(extract(epoch from(clock_timestamp()-p_now)))>60 OR p_series IS NULL OR cardinality(p_series) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Invalid recovery claim';END IF;
 -- Shared transaction admission precedes the SELECT snapshot in both queues.
 IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Central claims require read committed';END IF;
 IF NOT pg_try_advisory_xact_lock(1936745577,7011) THEN RETURN NULL;END IF;
 SELECT c.* INTO g FROM psp_history_v2.gaps c JOIN psp_history_v2.series a ON a.id=c.series_id
 WHERE c.series_id=ANY(p_series) AND a.rights_state='approved' AND a.origin='native' AND a.source_timezone='UTC' AND a.calendar_id<>'unknown'
 AND c.classification IN ('confirmed','provider-outage') AND c.attempts<5 AND c.next_attempt<=p_now
 AND (c.status IN ('pending','retry') OR (c.status='leased' AND c.lease_until<=p_now))
 AND NOT EXISTS(SELECT 1 FROM psp_history_v2.gaps o WHERE o.series_id=c.series_id AND o.id<>c.id AND o.status='leased' AND o.lease_until>p_now)
 AND NOT EXISTS(SELECT 1 FROM psp_history_v2.backfill_jobs b WHERE b.series_id=c.series_id AND b.status='leased' AND b.lease_until>p_now)
 ORDER BY CASE WHEN a.instrument='XAUUSD' THEN 0 WHEN a.instrument IN ('XAGUSD','EURUSD','GBPUSD','USDJPY','USDCHF','AUDUSD','USDCAD','NZDUSD') THEN 1 WHEN a.instrument IN ('BTCUSD','ETHUSD','XRPUSD','SOLUSD','BNBUSD','LTCUSD') THEN 2 WHEN a.instrument IN ('US30','NAS100','SPX500') THEN 3 ELSE 4 END,c.gap_end DESC,c.next_attempt,c.id LIMIT 1 FOR UPDATE OF c,a SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL;END IF;
 IF g.status='leased' THEN UPDATE psp_history_v2.gap_attempts SET outcome='expired',finished_at=p_now WHERE gap_id=g.id AND attempt=g.attempts;END IF;
 SELECT count(*) INTO n FROM psp_history_v2.candles WHERE series_id=g.series_id AND open_time=ANY(g.expected_opens) AND is_closed AND NOT is_incomplete;
 IF n=cardinality(g.expected_opens) THEN UPDATE psp_history_v2.gaps SET classification='recovered',status='recovered',covered_count=n,lease_token=NULL,lease_until=NULL WHERE id=g.id;RETURN NULL;END IF;
 UPDATE psp_history_v2.gaps SET status='leased',attempts=attempts+1,last_attempt=p_now,lease_token=p_token,lease_until=p_now+interval '2 minutes',covered_count=n WHERE id=g.id RETURNING * INTO g;
 INSERT INTO psp_history_v2.gap_attempts VALUES(g.id,g.attempts,p_token,p_now,NULL,'leased',n,NULL,NULL);
 SELECT * INTO STRICT s FROM psp_history_v2.series WHERE id=g.series_id;
 RETURN jsonb_build_object('id',g.id::text,'leaseToken',g.lease_token,'leaseUntil',(extract(epoch from g.lease_until)*1000)::bigint,'gapStart',(extract(epoch from g.gap_start)*1000)::bigint,'gapEnd',(extract(epoch from g.gap_end)*1000)::bigint,'classification',g.classification,'expectedOpens',(SELECT jsonb_agg((extract(epoch from t)*1000)::bigint ORDER BY t) FROM unnest(g.expected_opens) t WHERE NOT EXISTS(SELECT 1 FROM psp_history_v2.candles c WHERE c.series_id=g.series_id AND c.open_time=t AND c.is_closed AND NOT c.is_incomplete)),'series',jsonb_build_object('id',s.id,'collectionProvider',s.collection_provider,'upstreamSource',s.upstream_source,'instrument',s.instrument,'sourceSymbol',s.source_symbol,'timeframe',s.timeframe,'priceBasis',s.price_basis,'volumeType',s.volume_type,'calendarId',s.calendar_id,'sourceTimezone',s.source_timezone,'rightsState',s.rights_state,'rightsEvidenceRef',s.rights_evidence_ref));
END $$;
CREATE FUNCTION psp_history_v2.commit_central_recovery(p_id bigint,p_token uuid,p_now timestamptz,p_series bigint,p_rows jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE g psp_history_v2.gaps%ROWTYPE; s psp_history_v2.series%ROWTYPE; j psp_history_v2.import_jobs%ROWTYPE; n integer; sha text; result psp_history_v2.gaps%ROWTYPE;
BEGIN
 IF p_now IS NULL OR abs(extract(epoch from(clock_timestamp()-p_now)))>60 OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR pg_column_size(p_rows)>2097152 THEN RAISE EXCEPTION 'Invalid recovery payload';END IF;
 SELECT * INTO STRICT g FROM psp_history_v2.gaps WHERE id=p_id FOR UPDATE;
 IF g.status<>'leased' OR g.lease_token IS DISTINCT FROM p_token OR g.lease_until<=clock_timestamp() OR g.series_id<>p_series THEN RAISE EXCEPTION 'Stale or foreign lease';END IF;
 SELECT * INTO STRICT s FROM psp_history_v2.series WHERE id=g.series_id FOR SHARE;
 IF s.rights_state<>'approved' OR s.origin<>'native' OR s.source_timezone<>'UTC' THEN RAISE EXCEPTION 'Recovery source not approved';END IF;
 n:=jsonb_array_length(p_rows);
 IF n>1000 OR n>cardinality(g.expected_opens) OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) r WHERE NOT coalesce((r->>'openTime')::timestamptz=ANY(g.expected_opens),false)) OR (SELECT count(DISTINCT (r->>'openTime')::timestamptz) FROM jsonb_array_elements(p_rows) r)<>n THEN RAISE EXCEPTION 'Unexpected recovery openings';END IF;
 IF n>0 THEN
  sha:=encode(sha256(convert_to('central-recovery-v1|'||g.series_id||'|'||p_rows::text,'UTF8')),'hex');
  SELECT * INTO j FROM psp_history_v2.start_import(g.series_id,sha,n);
  IF j.state='staging' AND j.processed_rows=0 THEN SELECT * INTO j FROM psp_history_v2.append_import(j.id,0,p_rows);END IF;
  SELECT * INTO j FROM psp_history_v2.finish_import(j.id);
  IF j.state<>'committed' THEN RAISE EXCEPTION 'Recovery import incomplete';END IF;
 END IF;
 SELECT * INTO result FROM psp_history_v2.finish_gap(g.id,p_token,clock_timestamp(),'returned',NULL);
 RETURN jsonb_build_object('state',result.status,'covered',result.covered_count,'expected',cardinality(result.expected_opens));
END $$;
REVOKE ALL ON FUNCTION psp_history_v2.claim_central_recovery(timestamptz,uuid,bigint[]) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION psp_history_v2.commit_central_recovery(bigint,uuid,timestamptz,bigint,jsonb) FROM PUBLIC,anon,authenticated;
COMMIT;
