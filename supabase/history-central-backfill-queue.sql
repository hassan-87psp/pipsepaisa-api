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
 phase text NOT NULL DEFAULT 'pending' CHECK(phase IN ('pending','downloading','validating','ready-for-import','importing','completed','retry-scheduled','paused','permission-blocked','failed')),
 enabled boolean NOT NULL DEFAULT false,
 next_attempt timestamptz NOT NULL DEFAULT clock_timestamp(),
 lease_token uuid,
 lease_until timestamptz,
 gap_id bigint REFERENCES psp_history_v2.gaps(id),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 last_code text CHECK(length(last_code)<=80),
 downloaded_rows bigint NOT NULL DEFAULT 0 CHECK(downloaded_rows>=0),
 validated_rows bigint NOT NULL DEFAULT 0 CHECK(validated_rows>=0),
 imported_rows bigint NOT NULL DEFAULT 0 CHECK(imported_rows>=0),
 duplicate_rows bigint NOT NULL DEFAULT 0 CHECK(duplicate_rows>=0),
 rejected_rows bigint CHECK(rejected_rows>=0),
 missing_intervals bigint NOT NULL DEFAULT 0 CHECK(missing_intervals>=0),
 confirmed_closures bigint NOT NULL DEFAULT 0 CHECK(confirmed_closures>=0),
 last_successful_at timestamptz,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(series_id,start_at,target_end,revision),
 CHECK(isfinite(start_at) AND isfinite(cursor_at) AND isfinite(target_end) AND start_at<=cursor_at AND cursor_at<=target_end AND start_at<target_end),
 CHECK((status='leased')=(lease_token IS NOT NULL AND lease_until IS NOT NULL)),
 CHECK((status='gap')=(gap_id IS NOT NULL)),
 CHECK(status<>'done' OR cursor_at=target_end)
);
CREATE INDEX backfill_jobs_due_idx ON psp_history_v2.backfill_jobs(next_attempt,id) WHERE enabled;
CREATE FUNCTION psp_history_v2.backfill_width(t text) RETURNS integer LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT CASE t WHEN 'M1' THEN 60 WHEN 'M2' THEN 120 WHEN 'M3' THEN 180 WHEN 'M5' THEN 300 WHEN 'M10' THEN 600 WHEN 'M15' THEN 900 WHEN 'M30' THEN 1800 WHEN 'M45' THEN 2700 WHEN 'H1' THEN 3600 WHEN 'H2' THEN 7200 WHEN 'H3' THEN 10800 WHEN 'H4' THEN 14400 WHEN 'H6' THEN 21600 WHEN 'H8' THEN 28800 WHEN 'H12' THEN 43200 WHEN 'D1' THEN 86400 END
$$;
CREATE FUNCTION psp_history_v2.claim_backfill(p_now timestamptz,p_token uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE j psp_history_v2.backfill_jobs%ROWTYPE; s psp_history_v2.series%ROWTYPE;
BEGIN
 IF p_now IS NULL OR p_token IS NULL OR abs(extract(epoch from clock_timestamp()-p_now))>60 THEN RAISE EXCEPTION 'Invalid claim';END IF;
 -- Shared transaction admission precedes the SELECT snapshot in both queues.
 IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Central claims require read committed';END IF;
 IF NOT pg_try_advisory_xact_lock(1936745577,7011) THEN RETURN NULL;END IF;
 -- Retire expired final attempts and terminal gaps rather than leaving them leased forever.
 UPDATE psp_history_v2.backfill_jobs SET status='blocked',phase='failed',lease_token=NULL,lease_until=NULL,last_code='final-lease-expired',updated_at=p_now WHERE status='leased' AND attempts>=8 AND lease_until<=p_now;
 UPDATE psp_history_v2.backfill_jobs b SET status='blocked',phase='failed',gap_id=NULL,last_code='gap-terminal',updated_at=p_now FROM psp_history_v2.gaps g WHERE b.status='gap' AND b.gap_id=g.id AND g.status='terminal';
 -- Gap recovery must prove every expected candle remains present before cursor advances.
 UPDATE psp_history_v2.backfill_jobs b SET cursor_at=g.gap_end,status=CASE WHEN g.gap_end=b.target_end THEN 'done' ELSE 'pending' END,phase=CASE WHEN g.gap_end=b.target_end THEN 'completed' ELSE 'pending' END,gap_id=NULL,attempts=0,next_attempt=p_now,last_successful_at=p_now,updated_at=p_now
 FROM psp_history_v2.gaps g,psp_history_v2.series a
 WHERE b.enabled AND b.status='gap' AND b.gap_id=g.id AND a.id=b.series_id AND a.rights_state='approved'
 AND g.series_id=b.series_id AND g.gap_start=b.cursor_at AND g.gap_end<=b.target_end AND g.status='recovered'
 AND cardinality(g.expected_opens)>0 AND NOT EXISTS(SELECT 1 FROM unnest(g.expected_opens) AS e(t) WHERE NOT EXISTS(SELECT 1 FROM psp_history_v2.candles c WHERE c.series_id=b.series_id AND c.open_time=e.t AND c.is_closed AND NOT c.is_incomplete));
 SELECT b.* INTO j FROM psp_history_v2.backfill_jobs b JOIN psp_history_v2.series a ON a.id=b.series_id
 WHERE b.enabled AND a.rights_state='approved' AND a.origin='native' AND a.source_timezone='UTC' AND a.calendar_id<>'unknown' AND psp_history_v2.backfill_width(a.timeframe) IS NOT NULL
 AND b.cursor_at<b.target_end AND b.next_attempt<=p_now AND b.attempts<8
 AND (b.status IN ('pending','retry') OR (b.status='leased' AND b.lease_until<=p_now))
 AND NOT EXISTS(SELECT 1 FROM psp_history_v2.backfill_jobs o WHERE o.series_id=b.series_id AND o.id<>b.id AND o.status='leased' AND o.lease_until>p_now)
 AND NOT EXISTS(SELECT 1 FROM psp_history_v2.gaps g WHERE g.series_id=b.series_id AND g.status='leased' AND g.lease_until>p_now)
 ORDER BY CASE a.instrument WHEN 'XAUUSD' THEN 0 WHEN 'XAGUSD' THEN 1 WHEN 'EURUSD' THEN 2 WHEN 'GBPUSD' THEN 3 WHEN 'USDJPY' THEN 4 WHEN 'USDCHF' THEN 5 WHEN 'AUDUSD' THEN 6 WHEN 'USDCAD' THEN 7 WHEN 'NZDUSD' THEN 8 ELSE 9 END,
  CASE a.timeframe WHEN 'M1' THEN 0 WHEN 'M5' THEN 1 WHEN 'M15' THEN 2 WHEN 'M30' THEN 3 WHEN 'H1' THEN 4 WHEN 'H4' THEN 5 WHEN 'D1' THEN 6 ELSE 7 END,
  b.start_at DESC,b.id LIMIT 1 FOR UPDATE OF b,a SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL;END IF;
 UPDATE psp_history_v2.backfill_jobs SET status='leased',phase='downloading',lease_token=p_token,lease_until=p_now+interval '2 minutes',attempts=attempts+1,updated_at=p_now WHERE id=j.id RETURNING * INTO j;
 SELECT * INTO STRICT s FROM psp_history_v2.series WHERE id=j.series_id;
 RETURN jsonb_build_object('id',j.id::text,'leaseToken',j.lease_token,'leaseUntil',(extract(epoch from j.lease_until)*1000)::bigint,'start',(extract(epoch from j.cursor_at)*1000)::bigint,'targetEnd',(extract(epoch from j.target_end)*1000)::bigint,'pageSlots',j.page_slots,'manifest',jsonb_build_object('seriesId',s.id,'provider',s.collection_provider,'upstreamSource',s.upstream_source,'instrument',s.instrument,'sourceSymbol',s.source_symbol,'timeframe',s.timeframe,'priceBasis',s.price_basis,'volumeType',s.volume_type,'calendarId',s.calendar_id,'inputTimezone','UTC','revision',j.revision));
END $$;
CREATE FUNCTION psp_history_v2.mark_backfill_phase(p_id bigint,p_token uuid,p_now timestamptz,p_phase text) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE j psp_history_v2.backfill_jobs%ROWTYPE;
BEGIN
 IF p_now IS NULL OR abs(extract(epoch from clock_timestamp()-p_now))>60 OR p_phase IS NULL OR p_phase NOT IN ('validating','ready-for-import','importing') THEN RAISE EXCEPTION 'Invalid phase';END IF;
 SELECT * INTO STRICT j FROM psp_history_v2.backfill_jobs WHERE id=p_id FOR UPDATE;
 IF j.status<>'leased' OR j.lease_token IS DISTINCT FROM p_token OR j.lease_until<=p_now OR NOT j.enabled OR NOT EXISTS(SELECT 1 FROM psp_history_v2.series s WHERE s.id=j.series_id AND s.rights_state='approved') THEN RAISE EXCEPTION 'Stale or unapproved phase';END IF;
 IF NOT ((j.phase='downloading' AND p_phase='validating') OR (j.phase='validating' AND p_phase='ready-for-import') OR (j.phase='ready-for-import' AND p_phase='importing')) THEN RAISE EXCEPTION 'Invalid phase transition';END IF;
 UPDATE psp_history_v2.backfill_jobs SET phase=p_phase,updated_at=p_now WHERE id=p_id;
 RETURN p_phase;
END $$;
CREATE FUNCTION psp_history_v2.settle_backfill(p_id bigint,p_token uuid,p_now timestamptz,p_state text,p_next timestamptz,p_gap bigint,p_evidence text,p_expected timestamptz[],p_job bigint,p_code text,p_returned integer DEFAULT 0) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE j psp_history_v2.backfill_jobs%ROWTYPE; s psp_history_v2.series%ROWTYPE; w integer; g psp_history_v2.gaps%ROWTYPE; i psp_history_v2.import_jobs%ROWTYPE;
BEGIN
 IF p_now IS NULL OR abs(extract(epoch from clock_timestamp()-p_now))>60 OR p_state IS NULL OR p_state NOT IN ('advance','gap','retry','blocked') OR length(p_code)>80 THEN RAISE EXCEPTION 'Invalid settlement';END IF;
 SELECT * INTO STRICT j FROM psp_history_v2.backfill_jobs WHERE id=p_id FOR UPDATE;
 IF j.status<>'leased' OR j.lease_token IS DISTINCT FROM p_token OR j.lease_until<=p_now THEN RAISE EXCEPTION 'Stale lease';END IF;
 SELECT * INTO STRICT s FROM psp_history_v2.series WHERE id=j.series_id FOR SHARE;
 w:=psp_history_v2.backfill_width(s.timeframe);
 IF NOT j.enabled OR s.rights_state<>'approved' THEN p_state:='blocked';p_code:='disabled-or-rights-revoked';END IF;
 IF p_state IN ('advance','gap') THEN
  IF p_returned IS NULL OR p_returned<0 OR p_returned>j.page_slots OR (p_returned=0 AND p_job IS NOT NULL) OR (p_returned>0 AND p_job IS NULL) THEN RAISE EXCEPTION 'Invalid checkpoint counts';END IF;
  IF p_returned>0 THEN
   SELECT * INTO STRICT i FROM psp_history_v2.import_jobs WHERE id=p_job AND series_id=j.series_id AND state='committed';
   IF i.expected_rows<>p_returned OR i.processed_rows<>p_returned OR i.inserted_rows>p_returned THEN RAISE EXCEPTION 'Unproved checkpoint counts';END IF;
  END IF;
 END IF;
 IF p_state='advance' THEN
  IF w IS NULL OR p_next IS NULL OR p_next<=j.cursor_at OR p_next>least(j.target_end,p_now,j.cursor_at+make_interval(secs=>w*j.page_slots)) OR mod(extract(epoch from p_next),w)<>0 OR p_evidence IS NULL OR length(btrim(p_evidence)) NOT BETWEEN 1 AND 240 OR p_expected IS NULL OR cardinality(p_expected)>j.page_slots OR EXISTS(SELECT 1 FROM unnest(p_expected) e(t) WHERE e.t IS NULL OR e.t<j.cursor_at OR e.t>=p_next OR mod(extract(epoch from e.t),w)<>0 OR NOT EXISTS(SELECT 1 FROM psp_history_v2.candles c WHERE c.series_id=j.series_id AND c.open_time=e.t AND c.is_closed AND NOT c.is_incomplete)) THEN RAISE EXCEPTION 'Unproved advance';END IF;
  IF cardinality(p_expected)>0 AND p_returned=0 THEN RAISE EXCEPTION 'Missing import receipt';END IF;
  UPDATE psp_history_v2.backfill_jobs SET cursor_at=p_next,status=CASE WHEN p_next=target_end THEN 'done' ELSE 'pending' END,phase=CASE WHEN p_next=target_end THEN 'completed' ELSE 'pending' END,attempts=0,next_attempt=p_now,lease_token=NULL,lease_until=NULL,last_code=NULL,downloaded_rows=downloaded_rows+p_returned,validated_rows=validated_rows+p_returned,imported_rows=imported_rows+CASE WHEN p_returned>0 THEN i.inserted_rows ELSE 0 END,duplicate_rows=duplicate_rows+CASE WHEN p_returned>0 THEN p_returned-i.inserted_rows ELSE 0 END,confirmed_closures=confirmed_closures+CASE WHEN p_returned=0 THEN (extract(epoch from p_next-j.cursor_at)/w)::bigint ELSE 0 END,last_successful_at=p_now,updated_at=p_now WHERE id=j.id;
 ELSIF p_state='gap' THEN
  SELECT * INTO STRICT g FROM psp_history_v2.gaps WHERE id=p_gap;
  IF w IS NULL OR g.series_id<>j.series_id OR g.gap_start<>j.cursor_at OR g.gap_end>least(j.target_end,p_now,j.cursor_at+make_interval(secs=>w*j.page_slots)) OR g.classification NOT IN ('confirmed','provider-outage','recovered') THEN RAISE EXCEPTION 'Wrong gap identity';END IF;
  UPDATE psp_history_v2.backfill_jobs SET status='gap',phase='paused',gap_id=g.id,lease_token=NULL,lease_until=NULL,last_code=p_code,downloaded_rows=downloaded_rows+p_returned,validated_rows=validated_rows+p_returned,imported_rows=imported_rows+CASE WHEN p_returned>0 THEN i.inserted_rows ELSE 0 END,duplicate_rows=duplicate_rows+CASE WHEN p_returned>0 THEN p_returned-i.inserted_rows ELSE 0 END,missing_intervals=missing_intervals+(SELECT count(*) FROM unnest(g.expected_opens) e(t) WHERE NOT EXISTS(SELECT 1 FROM psp_history_v2.candles c WHERE c.series_id=j.series_id AND c.open_time=e.t AND c.is_closed AND NOT c.is_incomplete)),updated_at=p_now WHERE id=j.id;
 ELSE
  UPDATE psp_history_v2.backfill_jobs SET status=CASE WHEN p_state='blocked' OR attempts>=8 THEN 'blocked' ELSE 'retry' END,phase=CASE WHEN p_code='disabled-or-rights-revoked' OR p_code='runtime-approval-missing' THEN 'permission-blocked' WHEN p_state='blocked' OR attempts>=8 THEN 'failed' ELSE 'retry-scheduled' END,next_attempt=p_now+make_interval(secs=>least(3600,30*power(2,least(attempts,7))::integer)),lease_token=NULL,lease_until=NULL,last_code=p_code,updated_at=p_now WHERE id=j.id;
 END IF;
 RETURN p_state;
END $$;
-- Persistent provider admission shared by every central scheduler instance.
-- No provider call is authorized by this table alone; the runtime registry and
-- series rights checks remain mandatory. No public grants.
CREATE TABLE psp_history_v2.provider_request_gate (
 provider_id text PRIMARY KEY CHECK(provider_id ~ '^[a-z][a-z0-9-]{0,79}$'),
 last_started_at timestamptz NOT NULL,
 cooldown_until timestamptz NOT NULL DEFAULT '-infinity',
 min_interval_ms integer NOT NULL CHECK(min_interval_ms BETWEEN 1000 AND 60000)
);
ALTER TABLE psp_history_v2.provider_request_gate ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION psp_history_v2.reserve_provider_request(p_provider text,p_interval integer) RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $provider_gate$
DECLARE stamp timestamptz; reserved timestamptz; delay_ms integer;
BEGIN
 IF p_provider IS NULL OR p_provider !~ '^[a-z][a-z0-9-]{0,79}$' OR p_interval IS NULL OR p_interval NOT BETWEEN 1000 AND 60000 THEN RAISE EXCEPTION 'Invalid provider admission'; END IF;
 IF NOT EXISTS(SELECT 1 FROM psp_history_v2.series WHERE collection_provider=p_provider AND rights_state='approved') THEN RAISE EXCEPTION 'Provider not approved'; END IF;
 stamp:=clock_timestamp();
 INSERT INTO psp_history_v2.provider_request_gate AS gate(provider_id,last_started_at,min_interval_ms)
 VALUES(p_provider,stamp,p_interval)
 ON CONFLICT(provider_id) DO UPDATE SET last_started_at=clock_timestamp(),min_interval_ms=greatest(gate.min_interval_ms,excluded.min_interval_ms)
 WHERE greatest(gate.cooldown_until,gate.last_started_at+greatest(gate.min_interval_ms,excluded.min_interval_ms)*interval '1 millisecond')<=clock_timestamp()
 RETURNING last_started_at INTO reserved;
 IF FOUND THEN RETURN 0; END IF;
 SELECT greatest(1,least(60000,ceil(extract(epoch FROM(greatest(cooldown_until,last_started_at+greatest(min_interval_ms,p_interval)*interval '1 millisecond')-clock_timestamp()))*1000)))::integer INTO STRICT delay_ms
 FROM psp_history_v2.provider_request_gate WHERE provider_id=p_provider;
 RETURN delay_ms;
END;
$provider_gate$;
CREATE FUNCTION psp_history_v2.defer_provider_request(p_provider text,p_delay_ms bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $provider_cooldown$
BEGIN
 IF p_provider IS NULL OR p_delay_ms IS NULL OR p_delay_ms<1000 OR p_delay_ms>9007199254740991 THEN RAISE EXCEPTION 'Invalid provider cooldown'; END IF;
 UPDATE psp_history_v2.provider_request_gate SET cooldown_until=greatest(cooldown_until,clock_timestamp()+p_delay_ms::double precision*interval '1 millisecond') WHERE provider_id=p_provider;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing provider reservation'; END IF;
 RETURN true;
END;
$provider_cooldown$;
REVOKE ALL ON FUNCTION psp_history_v2.defer_provider_request(text,bigint) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON psp_history_v2.provider_request_gate FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION psp_history_v2.reserve_provider_request(text,integer) FROM PUBLIC,anon,authenticated;
ALTER TABLE psp_history_v2.backfill_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA psp_history_v2 FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA psp_history_v2 FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA psp_history_v2 FROM PUBLIC;
COMMIT;
