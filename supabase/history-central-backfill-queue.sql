-- Candidate only. Apply after isolated restore and reviewed shadow/import/gap migrations.
BEGIN;
CREATE TABLE psp_history_v2.backfill_jobs (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 series_id bigint NOT NULL REFERENCES psp_history_v2.series(id),
 revision text NOT NULL CHECK(length(revision) BETWEEN 1 AND 120),
 start_at timestamptz NOT NULL,
 cursor_at timestamptz NOT NULL,
 target_end timestamptz NOT NULL,
 page_slots integer NOT NULL DEFAULT 1000 CHECK(page_slots BETWEEN 1 AND 1000),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','leased','retry','gap','done','blocked')),
 enabled boolean NOT NULL DEFAULT false,
 next_attempt timestamptz NOT NULL DEFAULT clock_timestamp(),
 lease_token uuid,
 lease_until timestamptz,
 gap_id bigint REFERENCES psp_history_v2.gaps(id),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 last_code text CHECK(length(last_code)<=80),
 UNIQUE(series_id,start_at,target_end,revision),
 CHECK(isfinite(start_at) AND isfinite(cursor_at) AND isfinite(target_end) AND start_at<=cursor_at AND cursor_at<=target_end AND start_at<target_end),
 CHECK((status='leased')=(lease_token IS NOT NULL AND lease_until IS NOT NULL)),
 CHECK((status='gap')=(gap_id IS NOT NULL)),
 CHECK(status<>'done' OR cursor_at=target_end)
);
CREATE INDEX backfill_jobs_due_idx ON psp_history_v2.backfill_jobs(next_attempt,id) WHERE enabled;
CREATE FUNCTION psp_history_v2.backfill_width(t text) RETURNS integer LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT CASE t WHEN 'M1' THEN 60 WHEN 'M2' THEN 120 WHEN 'M3' THEN 180 WHEN 'M5' THEN 300 WHEN 'M10' THEN 600 WHEN 'M15' THEN 900 WHEN 'M30' THEN 1800 WHEN 'M45' THEN 2700 WHEN 'H1' THEN 3600 WHEN 'H2' THEN 7200 WHEN 'H3' THEN 10800 WHEN 'H4' THEN 14400 WHEN 'H6' THEN 21600 WHEN 'H8' THEN 28800 WHEN 'H12' THEN 43200 END
$$;
CREATE FUNCTION psp_history_v2.claim_backfill(p_now timestamptz,p_token uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE j psp_history_v2.backfill_jobs%ROWTYPE; s psp_history_v2.series%ROWTYPE;
BEGIN
 IF p_now IS NULL OR p_token IS NULL OR abs(extract(epoch from clock_timestamp()-p_now))>60 THEN RAISE EXCEPTION 'Invalid claim';END IF;
 -- Retire expired final attempts and terminal gaps rather than leaving them leased forever.
 UPDATE psp_history_v2.backfill_jobs SET status='blocked',lease_token=NULL,lease_until=NULL,last_code='final-lease-expired' WHERE status='leased' AND attempts>=8 AND lease_until<=p_now;
 UPDATE psp_history_v2.backfill_jobs b SET status='blocked',gap_id=NULL,last_code='gap-terminal' FROM psp_history_v2.gaps g WHERE b.status='gap' AND b.gap_id=g.id AND g.status='terminal';
 -- Gap recovery must prove every expected candle remains present before cursor advances.
 UPDATE psp_history_v2.backfill_jobs b SET cursor_at=g.gap_end,status=CASE WHEN g.gap_end=b.target_end THEN 'done' ELSE 'pending' END,gap_id=NULL,attempts=0,next_attempt=p_now
 FROM psp_history_v2.gaps g,psp_history_v2.series a
 WHERE b.enabled AND b.status='gap' AND b.gap_id=g.id AND a.id=b.series_id AND a.rights_state='approved'
 AND g.series_id=b.series_id AND g.gap_start=b.cursor_at AND g.gap_end<=b.target_end AND g.status='recovered'
 AND cardinality(g.expected_opens)>0 AND NOT EXISTS(SELECT 1 FROM unnest(g.expected_opens) AS e(t) WHERE NOT EXISTS(SELECT 1 FROM psp_history_v2.candles c WHERE c.series_id=b.series_id AND c.open_time=e.t AND c.is_closed AND NOT c.is_incomplete));
 SELECT b.* INTO j FROM psp_history_v2.backfill_jobs b JOIN psp_history_v2.series a ON a.id=b.series_id
 WHERE b.enabled AND a.rights_state='approved' AND a.origin='native' AND a.source_timezone='UTC' AND a.calendar_id<>'unknown' AND psp_history_v2.backfill_width(a.timeframe) IS NOT NULL
 AND b.cursor_at<b.target_end AND b.next_attempt<=p_now AND b.attempts<8
 AND (b.status IN ('pending','retry') OR (b.status='leased' AND b.lease_until<=p_now))
 AND NOT EXISTS(SELECT 1 FROM psp_history_v2.backfill_jobs o WHERE o.series_id=b.series_id AND o.id<>b.id AND o.status='leased' AND o.lease_until>p_now)
 ORDER BY CASE WHEN a.instrument='XAUUSD' THEN 0 ELSE 1 END,b.next_attempt,b.id LIMIT 1 FOR UPDATE OF b,a SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL;END IF;
 UPDATE psp_history_v2.backfill_jobs SET status='leased',lease_token=p_token,lease_until=p_now+interval '2 minutes',attempts=attempts+1 WHERE id=j.id RETURNING * INTO j;
 SELECT * INTO STRICT s FROM psp_history_v2.series WHERE id=j.series_id;
 RETURN jsonb_build_object('id',j.id::text,'leaseToken',j.lease_token,'leaseUntil',(extract(epoch from j.lease_until)*1000)::bigint,'start',(extract(epoch from j.cursor_at)*1000)::bigint,'targetEnd',(extract(epoch from j.target_end)*1000)::bigint,'pageSlots',j.page_slots,'manifest',jsonb_build_object('seriesId',s.id,'provider',s.collection_provider,'upstreamSource',s.upstream_source,'instrument',s.instrument,'sourceSymbol',s.source_symbol,'timeframe',s.timeframe,'priceBasis',s.price_basis,'volumeType',s.volume_type,'calendarId',s.calendar_id,'inputTimezone','UTC','revision',j.revision));
END $$;
CREATE FUNCTION psp_history_v2.settle_backfill(p_id bigint,p_token uuid,p_now timestamptz,p_state text,p_next timestamptz,p_gap bigint,p_evidence text,p_expected timestamptz[],p_job bigint,p_code text) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE j psp_history_v2.backfill_jobs%ROWTYPE; s psp_history_v2.series%ROWTYPE; w integer; g psp_history_v2.gaps%ROWTYPE;
BEGIN
 IF p_now IS NULL OR abs(extract(epoch from clock_timestamp()-p_now))>60 OR p_state IS NULL OR p_state NOT IN ('advance','gap','retry','blocked') OR length(p_code)>80 THEN RAISE EXCEPTION 'Invalid settlement';END IF;
 SELECT * INTO STRICT j FROM psp_history_v2.backfill_jobs WHERE id=p_id FOR UPDATE;
 IF j.status<>'leased' OR j.lease_token IS DISTINCT FROM p_token OR j.lease_until<=p_now THEN RAISE EXCEPTION 'Stale lease';END IF;
 SELECT * INTO STRICT s FROM psp_history_v2.series WHERE id=j.series_id FOR SHARE;
 w:=psp_history_v2.backfill_width(s.timeframe);
 IF NOT j.enabled OR s.rights_state<>'approved' THEN p_state:='blocked';p_code:='disabled-or-rights-revoked';END IF;
 IF p_state='advance' THEN
  IF w IS NULL OR p_next IS NULL OR p_next<=j.cursor_at OR p_next>least(j.target_end,p_now,j.cursor_at+make_interval(secs=>w*j.page_slots)) OR mod(extract(epoch from p_next),w)<>0 OR p_evidence IS NULL OR length(btrim(p_evidence)) NOT BETWEEN 1 AND 240 OR p_expected IS NULL OR cardinality(p_expected)>j.page_slots OR EXISTS(SELECT 1 FROM unnest(p_expected) e(t) WHERE e.t IS NULL OR e.t<j.cursor_at OR e.t>=p_next OR mod(extract(epoch from e.t),w)<>0 OR NOT EXISTS(SELECT 1 FROM psp_history_v2.candles c WHERE c.series_id=j.series_id AND c.open_time=e.t AND c.is_closed AND NOT c.is_incomplete)) THEN RAISE EXCEPTION 'Unproved advance';END IF;
  IF cardinality(p_expected)>0 AND NOT EXISTS(SELECT 1 FROM psp_history_v2.import_jobs i WHERE i.id=p_job AND i.series_id=j.series_id AND i.state='committed') THEN RAISE EXCEPTION 'Missing import receipt';END IF;
  UPDATE psp_history_v2.backfill_jobs SET cursor_at=p_next,status=CASE WHEN p_next=target_end THEN 'done' ELSE 'pending' END,attempts=0,next_attempt=p_now,lease_token=NULL,lease_until=NULL,last_code=NULL WHERE id=j.id;
 ELSIF p_state='gap' THEN
  SELECT * INTO STRICT g FROM psp_history_v2.gaps WHERE id=p_gap;
  IF w IS NULL OR g.series_id<>j.series_id OR g.gap_start<>j.cursor_at OR g.gap_end>least(j.target_end,p_now,j.cursor_at+make_interval(secs=>w*j.page_slots)) OR g.classification NOT IN ('confirmed','provider-outage','recovered') THEN RAISE EXCEPTION 'Wrong gap identity';END IF;
  UPDATE psp_history_v2.backfill_jobs SET status='gap',gap_id=g.id,lease_token=NULL,lease_until=NULL,last_code=p_code WHERE id=j.id;
 ELSE
  UPDATE psp_history_v2.backfill_jobs SET status=CASE WHEN p_state='blocked' OR attempts>=8 THEN 'blocked' ELSE 'retry' END,next_attempt=p_now+make_interval(secs=>least(3600,30*power(2,least(attempts,7))::integer)),lease_token=NULL,lease_until=NULL,last_code=p_code WHERE id=j.id;
 END IF;
 RETURN p_state;
END $$;
ALTER TABLE psp_history_v2.backfill_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA psp_history_v2 FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA psp_history_v2 FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA psp_history_v2 FROM PUBLIC;
COMMIT;
