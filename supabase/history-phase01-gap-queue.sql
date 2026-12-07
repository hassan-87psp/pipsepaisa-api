-- Apply only after reviewed private shadow schema. No scheduler, public endpoint or provider request.
BEGIN;
CREATE TABLE psp_history_v2.gaps (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 series_id bigint NOT NULL REFERENCES psp_history_v2.series(id),
 gap_start timestamptz NOT NULL,
 gap_end timestamptz NOT NULL,
 expected_opens timestamptz[] NOT NULL DEFAULT '{}',
 classification text NOT NULL CHECK(classification IN ('potential','confirmed','scheduled-closure','weekend','holiday','provider-outage','unavailable-range','unknown-session','recovered','permanently-unavailable')),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','leased','retry','recovered','terminal')),
 calendar_evidence text NOT NULL CHECK(length(calendar_evidence) BETWEEN 1 AND 240),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
 last_attempt timestamptz,
 next_attempt timestamptz NOT NULL DEFAULT clock_timestamp(),
 lease_token uuid,
 lease_until timestamptz,
 last_error text CHECK(length(last_error)<=240),
 covered_count integer NOT NULL DEFAULT 0,
 UNIQUE(series_id,gap_start,gap_end),
 CHECK(isfinite(gap_start) AND isfinite(gap_end) AND gap_end>gap_start),
 CHECK(cardinality(expected_opens)<=1000 AND covered_count BETWEEN 0 AND cardinality(expected_opens)),
 CHECK((status='leased')=(lease_token IS NOT NULL AND lease_until IS NOT NULL)),
 CHECK(status<>'recovered' OR classification='recovered')
);
CREATE INDEX gaps_eligible_idx ON psp_history_v2.gaps(next_attempt,id) WHERE status IN ('pending','retry','leased');
CREATE TABLE psp_history_v2.gap_attempts (
 gap_id bigint NOT NULL REFERENCES psp_history_v2.gaps(id),
 attempt integer NOT NULL CHECK(attempt BETWEEN 1 AND 5),
 lease_token uuid NOT NULL UNIQUE,
 started_at timestamptz NOT NULL,
 finished_at timestamptz,
 outcome text NOT NULL CHECK(outcome IN ('leased','recovered','retry','terminal','expired')),
 covered_before integer NOT NULL,
 covered_after integer,
 error_code text CHECK(length(error_code)<=240),
 PRIMARY KEY(gap_id,attempt)
);
CREATE FUNCTION psp_history_v2.validate_gap() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE s psp_history_v2.series%ROWTYPE; t timestamptz; prior timestamptz;
BEGIN
 SELECT * INTO STRICT s FROM psp_history_v2.series WHERE id=NEW.series_id;
 IF NEW.classification IN ('confirmed','provider-outage','recovered') AND (s.calendar_id='unknown' OR cardinality(NEW.expected_opens)=0) THEN RAISE EXCEPTION 'Verified calendar opens required'; END IF;
 FOREACH t IN ARRAY NEW.expected_opens LOOP
  IF t IS NULL OR NOT isfinite(t) OR t<NEW.gap_start OR t>=NEW.gap_end OR (prior IS NOT NULL AND t<=prior) THEN RAISE EXCEPTION 'Invalid expected opens'; END IF;
  prior:=t;
 END LOOP;
 IF TG_OP='UPDATE' AND ROW(OLD.series_id,OLD.gap_start,OLD.gap_end,OLD.expected_opens,OLD.calendar_evidence) IS DISTINCT FROM ROW(NEW.series_id,NEW.gap_start,NEW.gap_end,NEW.expected_opens,NEW.calendar_evidence) THEN RAISE EXCEPTION 'Immutable gap identity'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER validate_gap BEFORE INSERT OR UPDATE ON psp_history_v2.gaps FOR EACH ROW EXECUTE FUNCTION psp_history_v2.validate_gap();
CREATE FUNCTION psp_history_v2.claim_gap(p_now timestamptz,p_token uuid) RETURNS psp_history_v2.gaps LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE g psp_history_v2.gaps%ROWTYPE; n integer;
BEGIN
 IF p_token IS NULL OR p_now IS NULL OR abs(extract(epoch from(clock_timestamp()-p_now)))>60 THEN RAISE EXCEPTION 'Invalid claim clock'; END IF;
 -- Serialize claims for each series with the series row, skip active leases including overlapping ranges.
 SELECT candidate.* INTO g FROM psp_history_v2.gaps candidate JOIN psp_history_v2.series s ON s.id=candidate.series_id
 WHERE s.rights_state='approved' AND s.calendar_id<>'unknown'
 AND candidate.classification IN ('confirmed','provider-outage')
 AND candidate.attempts<5 AND candidate.next_attempt<=p_now
 AND (candidate.status IN ('pending','retry') OR (candidate.status='leased' AND candidate.lease_until<=p_now))
 AND NOT EXISTS(SELECT 1 FROM psp_history_v2.gaps other WHERE other.series_id=candidate.series_id AND other.id<>candidate.id AND other.status='leased' AND other.lease_until>p_now)
 ORDER BY candidate.next_attempt,candidate.id LIMIT 1 FOR UPDATE OF candidate,s SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF g.status='leased' THEN UPDATE psp_history_v2.gap_attempts SET outcome='expired',finished_at=p_now WHERE gap_id=g.id AND attempt=g.attempts; END IF;
 SELECT count(*) INTO n FROM psp_history_v2.candles WHERE series_id=g.series_id AND open_time=ANY(g.expected_opens) AND is_closed AND NOT is_incomplete;
 IF n=cardinality(g.expected_opens) THEN
  UPDATE psp_history_v2.gaps SET classification='recovered',status='recovered',covered_count=n,lease_token=NULL,lease_until=NULL WHERE id=g.id; RETURN NULL;
 END IF;
 UPDATE psp_history_v2.gaps SET status='leased',attempts=attempts+1,last_attempt=p_now,lease_token=p_token,lease_until=p_now+interval '2 minutes',covered_count=n WHERE id=g.id RETURNING * INTO g;
 INSERT INTO psp_history_v2.gap_attempts VALUES(g.id,g.attempts,p_token,p_now,NULL,'leased',n,NULL,NULL);
 RETURN g;
END $$;
CREATE FUNCTION psp_history_v2.finish_gap(p_id bigint,p_token uuid,p_now timestamptz,p_result text,p_error text DEFAULT NULL) RETURNS psp_history_v2.gaps LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE g psp_history_v2.gaps%ROWTYPE; n integer; next_status text; next_class text;
BEGIN
 IF p_now IS NULL OR abs(extract(epoch from(clock_timestamp()-p_now)))>60 OR p_result NOT IN ('returned','temporary','rate-limit','permanent') OR p_result IS NULL OR length(p_error)>240 THEN RAISE EXCEPTION 'Invalid completion'; END IF;
 SELECT * INTO STRICT g FROM psp_history_v2.gaps WHERE id=p_id FOR UPDATE;
 IF g.status<>'leased' OR g.lease_token IS DISTINCT FROM p_token OR g.lease_until<p_now THEN RAISE EXCEPTION 'Stale recovery lease'; END IF;
 SELECT count(*) INTO n FROM psp_history_v2.candles WHERE series_id=g.series_id AND open_time=ANY(g.expected_opens) AND is_closed AND NOT is_incomplete;
 next_class:=g.classification;
 IF n=cardinality(g.expected_opens) THEN next_status:='recovered';next_class:='recovered';
 ELSIF p_result='permanent' THEN next_status:='terminal';next_class:='permanently-unavailable';
 ELSIF g.attempts>=5 THEN next_status:='terminal';
 ELSE next_status:='retry';END IF;
 UPDATE psp_history_v2.gap_attempts SET finished_at=p_now,outcome=next_status,covered_after=n,error_code=p_error WHERE gap_id=g.id AND attempt=g.attempts;
 UPDATE psp_history_v2.gaps SET status=next_status,classification=next_class,covered_count=n,lease_token=NULL,lease_until=NULL,last_error=p_error,
 next_attempt=p_now+make_interval(secs=>greatest(CASE WHEN p_result='rate-limit' THEN 120 ELSE 30 END,30*power(2,g.attempts-1)::integer)) WHERE id=g.id RETURNING * INTO g;
 RETURN g;
END $$;
-- Expired final attempts are retired instead of being re-requested forever.
CREATE FUNCTION psp_history_v2.retire_expired_gaps(p_now timestamptz) RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE n integer;
BEGIN
 IF p_now IS NULL OR abs(extract(epoch from(clock_timestamp()-p_now)))>60 THEN RAISE EXCEPTION 'Invalid clock';END IF;
 WITH retired AS (UPDATE psp_history_v2.gaps SET status='terminal',lease_token=NULL,lease_until=NULL,last_error='final-lease-expired' WHERE status='leased' AND attempts=5 AND lease_until<=p_now RETURNING id,attempts)
 UPDATE psp_history_v2.gap_attempts a SET outcome='expired',finished_at=p_now,error_code='final-lease-expired' FROM retired r WHERE a.gap_id=r.id AND a.attempt=r.attempts;
 GET DIAGNOSTICS n=ROW_COUNT;RETURN n;
END $$;
ALTER TABLE psp_history_v2.gaps ENABLE ROW LEVEL SECURITY;
ALTER TABLE psp_history_v2.gap_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA psp_history_v2 FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA psp_history_v2 FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA psp_history_v2 FROM PUBLIC;
COMMIT;
