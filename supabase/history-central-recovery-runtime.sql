-- Candidate only. Run after shadow, gap and import-state migrations in isolated restore.
BEGIN;
CREATE FUNCTION psp_history_v2.claim_central_recovery(p_now timestamptz,p_token uuid,p_series bigint[]) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE g psp_history_v2.gaps%ROWTYPE; s psp_history_v2.series%ROWTYPE; n integer;
BEGIN
 IF p_now IS NULL OR p_token IS NULL OR abs(extract(epoch from(clock_timestamp()-p_now)))>60 OR p_series IS NULL OR cardinality(p_series) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Invalid recovery claim';END IF;
 SELECT c.* INTO g FROM psp_history_v2.gaps c JOIN psp_history_v2.series a ON a.id=c.series_id
 WHERE c.series_id=ANY(p_series) AND a.rights_state='approved' AND a.origin='native' AND a.source_timezone='UTC' AND a.calendar_id<>'unknown'
 AND c.classification IN ('confirmed','provider-outage') AND c.attempts<5 AND c.next_attempt<=p_now
 AND (c.status IN ('pending','retry') OR (c.status='leased' AND c.lease_until<=p_now))
 AND NOT EXISTS(SELECT 1 FROM psp_history_v2.gaps o WHERE o.series_id=c.series_id AND o.id<>c.id AND o.status='leased' AND o.lease_until>p_now)
 ORDER BY CASE WHEN a.instrument='XAUUSD' THEN 0 ELSE 1 END,c.next_attempt,c.id LIMIT 1 FOR UPDATE OF c,a SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL;END IF;
 IF g.status='leased' THEN UPDATE psp_history_v2.gap_attempts SET outcome='expired',finished_at=p_now WHERE gap_id=g.id AND attempt=g.attempts;END IF;
 SELECT count(*) INTO n FROM psp_history_v2.candles WHERE series_id=g.series_id AND open_time=ANY(g.expected_opens) AND is_closed AND NOT is_incomplete;
 IF n=cardinality(g.expected_opens) THEN UPDATE psp_history_v2.gaps SET classification='recovered',status='recovered',covered_count=n,lease_token=NULL,lease_until=NULL WHERE id=g.id;RETURN NULL;END IF;
 UPDATE psp_history_v2.gaps SET status='leased',attempts=attempts+1,last_attempt=p_now,lease_token=p_token,lease_until=p_now+interval '2 minutes',covered_count=n WHERE id=g.id RETURNING * INTO g;
 INSERT INTO psp_history_v2.gap_attempts VALUES(g.id,g.attempts,p_token,p_now,NULL,'leased',n,NULL,NULL);
 SELECT * INTO STRICT s FROM psp_history_v2.series WHERE id=g.series_id;
 RETURN jsonb_build_object('id',g.id::text,'leaseToken',g.lease_token,'leaseUntil',(extract(epoch from g.lease_until)*1000)::bigint,'gapStart',(extract(epoch from g.gap_start)*1000)::bigint,'gapEnd',(extract(epoch from g.gap_end)*1000)::bigint,'classification',g.classification,'expectedOpens',(SELECT jsonb_agg((extract(epoch from t)*1000)::bigint ORDER BY t) FROM unnest(g.expected_opens) t),'series',jsonb_build_object('id',s.id,'collectionProvider',s.collection_provider,'upstreamSource',s.upstream_source,'instrument',s.instrument,'sourceSymbol',s.source_symbol,'timeframe',s.timeframe,'priceBasis',s.price_basis,'volumeType',s.volume_type,'calendarId',s.calendar_id,'sourceTimezone',s.source_timezone,'rightsState',s.rights_state,'rightsEvidenceRef',s.rights_evidence_ref));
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
