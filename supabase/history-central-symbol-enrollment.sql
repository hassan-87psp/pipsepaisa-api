-- Candidate only, after central backfill queue. Disabled enrollment never constitutes source authorization.
BEGIN;
CREATE TABLE psp_history_v2.backfill_enrollment (
 job_id bigint PRIMARY KEY REFERENCES psp_history_v2.backfill_jobs(id),
 rights_evidence text NOT NULL CHECK(length(btrim(rights_evidence)) BETWEEN 1 AND 512),
 availability_evidence text NOT NULL CHECK(length(btrim(availability_evidence)) BETWEEN 1 AND 512),
 verified_start timestamptz NOT NULL,
 verified_end timestamptz NOT NULL,
 enrolled_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE psp_history_v2.backfill_enrollment ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION psp_history_v2.enroll_backfill(p_series bigint,p_revision text,p_start timestamptz,p_end timestamptz,p_slots integer,p_rights text,p_availability text,p_verified_start timestamptz,p_verified_end timestamptz) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE s psp_history_v2.series%ROWTYPE; j psp_history_v2.backfill_jobs%ROWTYPE; e psp_history_v2.backfill_enrollment%ROWTYPE; w integer;
BEGIN
 SELECT * INTO STRICT s FROM psp_history_v2.series WHERE id=p_series FOR UPDATE;
 w:=psp_history_v2.backfill_width(s.timeframe);
 IF s.rights_state<>'approved' OR s.rights_evidence_ref IS DISTINCT FROM p_rights OR s.origin<>'native' OR s.source_timezone<>'UTC' OR w IS NULL OR p_rights IS NULL OR p_availability IS NULL OR length(btrim(p_rights)) NOT BETWEEN 1 AND 512 OR length(btrim(p_availability)) NOT BETWEEN 1 AND 512 OR p_revision IS NULL OR length(btrim(p_revision)) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'Unapproved enrollment';END IF;
 IF p_start IS NULL OR p_end IS NULL OR NOT isfinite(p_start) OR NOT isfinite(p_end) OR p_start<'2000-01-01 00:00 UTC' OR p_end<=p_start OR p_end>clock_timestamp() OR mod(extract(epoch from p_start),w)<>0 OR mod(extract(epoch from p_end),w)<>0 OR p_slots IS NULL OR p_slots NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Invalid historical range';END IF;
 IF p_verified_start IS NULL OR p_verified_end IS NULL OR NOT isfinite(p_verified_start) OR NOT isfinite(p_verified_end) OR p_verified_start>p_start OR p_verified_end<p_end OR p_verified_end>clock_timestamp() OR p_verified_start>=p_verified_end THEN RAISE EXCEPTION 'Unverified availability range';END IF;
 SELECT * INTO j FROM psp_history_v2.backfill_jobs WHERE series_id=p_series AND revision=p_revision AND start_at=p_start AND target_end=p_end;
 IF FOUND THEN
  SELECT * INTO e FROM psp_history_v2.backfill_enrollment WHERE job_id=j.id;
  IF NOT FOUND OR e.rights_evidence<>p_rights OR e.availability_evidence<>p_availability OR e.verified_start<>p_verified_start OR e.verified_end<>p_verified_end OR j.page_slots<>p_slots THEN RAISE EXCEPTION 'Enrollment conflict';END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM psp_history_v2.backfill_jobs WHERE series_id=p_series AND start_at<p_end AND target_end>p_start) THEN RAISE EXCEPTION 'Overlapping enrollment';END IF;
  INSERT INTO psp_history_v2.backfill_jobs(series_id,revision,start_at,cursor_at,target_end,page_slots,enabled) VALUES(p_series,p_revision,p_start,p_start,p_end,p_slots,false) RETURNING * INTO j;
  INSERT INTO psp_history_v2.backfill_enrollment(job_id,rights_evidence,availability_evidence,verified_start,verified_end) VALUES(j.id,p_rights,p_availability,p_verified_start,p_verified_end);
 END IF;
 RETURN jsonb_build_object('id',j.id::text,'enabled',j.enabled,'status',j.status,'cursor',j.cursor_at,'targetEnd',j.target_end);
END $$;
REVOKE ALL ON psp_history_v2.backfill_enrollment FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION psp_history_v2.enroll_backfill(bigint,text,timestamptz,timestamptz,integer,text,text,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated;
COMMIT;
