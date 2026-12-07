-- Candidate private import staging. Requires reviewed shadow schema first.
BEGIN;
CREATE TABLE psp_history_v2.import_jobs(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 series_id bigint NOT NULL REFERENCES psp_history_v2.series(id),
 dataset_sha256 text NOT NULL CHECK(dataset_sha256~'^[0-9a-f]{64}$'),
 expected_rows integer NOT NULL CHECK(expected_rows BETWEEN 1 AND 600000),
 processed_rows integer NOT NULL DEFAULT 0 CHECK(processed_rows BETWEEN 0 AND expected_rows),
 state text NOT NULL DEFAULT 'staging' CHECK(state IN ('staging','committed','cancelled')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 finished_at timestamptz,
 inserted_rows integer NOT NULL DEFAULT 0 CHECK(inserted_rows>=0),
 UNIQUE(series_id,dataset_sha256),
 CHECK((state='staging')=(finished_at IS NULL))
);
CREATE TABLE psp_history_v2.import_batches(
 job_id bigint NOT NULL REFERENCES psp_history_v2.import_jobs(id),
 offset_rows integer NOT NULL CHECK(offset_rows>=0),
 row_count integer NOT NULL CHECK(row_count BETWEEN 1 AND 1000),
 payload_sha256 text NOT NULL CHECK(payload_sha256~'^[0-9a-f]{64}$'),
 accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(job_id,offset_rows)
);
CREATE TABLE psp_history_v2.import_stage(
 job_id bigint NOT NULL REFERENCES psp_history_v2.import_jobs(id),
 open_time timestamptz NOT NULL,
 end_time timestamptz NOT NULL,
 open_price numeric NOT NULL, high_price numeric NOT NULL, low_price numeric NOT NULL, close_price numeric NOT NULL,
 volume numeric,
 source_revision text NOT NULL CHECK(length(source_revision) BETWEEN 1 AND 160),
 PRIMARY KEY(job_id,open_time),
 CHECK(isfinite(open_time) AND isfinite(end_time) AND end_time>open_time),
 CHECK(open_price>0 AND high_price>0 AND low_price>0 AND close_price>0),
 CHECK(open_price::text NOT IN ('NaN','Infinity','-Infinity') AND high_price::text NOT IN ('NaN','Infinity','-Infinity') AND low_price::text NOT IN ('NaN','Infinity','-Infinity') AND close_price::text NOT IN ('NaN','Infinity','-Infinity')),
 CHECK(high_price>=greatest(open_price,low_price,close_price) AND low_price<=least(open_price,high_price,close_price)),
 CHECK(volume IS NULL OR (volume>=0 AND volume::text NOT IN ('NaN','Infinity','-Infinity')))
);
CREATE FUNCTION psp_history_v2.start_import(p_series bigint,p_sha text,p_rows integer) RETURNS psp_history_v2.import_jobs
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE j psp_history_v2.import_jobs%ROWTYPE;s psp_history_v2.series%ROWTYPE;
BEGIN
 SELECT * INTO STRICT s FROM psp_history_v2.series WHERE id=p_series FOR SHARE;
 IF s.rights_state<>'approved' OR s.source_timezone<>'UTC' OR s.origin<>'native' OR s.timeframe NOT IN ('M1','M2','M3','M5','M10','M15','M30','M45','H1','H2','H3','H4','H6','H8','H12','D1') THEN RAISE EXCEPTION 'Approved fixed UTC native series required';END IF;
 INSERT INTO psp_history_v2.import_jobs(series_id,dataset_sha256,expected_rows) VALUES(p_series,p_sha,p_rows) ON CONFLICT(series_id,dataset_sha256) DO NOTHING;
 SELECT * INTO STRICT j FROM psp_history_v2.import_jobs WHERE series_id=p_series AND dataset_sha256=p_sha;
 IF j.expected_rows<>p_rows THEN RAISE EXCEPTION 'Dataset identity conflict';END IF;
 RETURN j;
END$$;
CREATE FUNCTION psp_history_v2.append_import(p_job bigint,p_offset integer,p_rows jsonb) RETURNS psp_history_v2.import_jobs
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE j psp_history_v2.import_jobs%ROWTYPE;s psp_history_v2.series%ROWTYPE;b psp_history_v2.import_batches%ROWTYPE;r jsonb;t timestamptz;e timestamptz;sha text;n integer;w integer;prior psp_history_v2.import_stage%ROWTYPE;
BEGIN
 IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR pg_column_size(p_rows)>2097152 THEN RAISE EXCEPTION 'Invalid batch';END IF;
 IF NOT pg_try_advisory_xact_lock(77120261207::bigint) THEN RAISE EXCEPTION 'Archive busy' USING ERRCODE='55P03';END IF;
 n:=jsonb_array_length(p_rows);IF n<1 OR n>1000 OR p_offset IS NULL OR p_offset<0 THEN RAISE EXCEPTION 'Invalid batch size or offset';END IF;
 sha:=encode(sha256(convert_to(p_rows::text,'UTF8')),'hex');
 SELECT * INTO STRICT j FROM psp_history_v2.import_jobs WHERE id=p_job FOR UPDATE;
 SELECT * INTO STRICT s FROM psp_history_v2.series WHERE id=j.series_id FOR SHARE;
 IF s.rights_state<>'approved' THEN RAISE EXCEPTION 'Storage rights revoked';END IF;
 SELECT * INTO b FROM psp_history_v2.import_batches WHERE job_id=p_job AND offset_rows=p_offset;
 IF FOUND THEN IF b.payload_sha256<>sha OR b.row_count<>n THEN RAISE EXCEPTION 'Conflicting batch replay';END IF;RETURN j;END IF;
 IF j.state<>'staging' OR j.processed_rows<>p_offset OR p_offset+n>j.expected_rows THEN RAISE EXCEPTION 'Invalid import cursor';END IF;
 IF pg_database_size(current_database())>=2000000000 OR (SELECT count(*) FROM psp_history_v2.import_stage)+n>600000 THEN RAISE EXCEPTION 'Import staging capacity exhausted';END IF;
 w:=CASE s.timeframe WHEN 'M1' THEN 60 WHEN 'M2' THEN 120 WHEN 'M3' THEN 180 WHEN 'M5' THEN 300 WHEN 'M10' THEN 600 WHEN 'M15' THEN 900 WHEN 'M30' THEN 1800 WHEN 'M45' THEN 2700 WHEN 'H1' THEN 3600 WHEN 'H2' THEN 7200 WHEN 'H3' THEN 10800 WHEN 'H4' THEN 14400 WHEN 'H6' THEN 21600 WHEN 'H8' THEN 28800 WHEN 'H12' THEN 43200 WHEN 'D1' THEN 86400 END;
 IF w IS NULL THEN RAISE EXCEPTION 'Unsupported fixed interval';END IF;
 FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
  IF jsonb_typeof(r) IS DISTINCT FROM 'object' OR NOT (r ?& ARRAY['openTime','endTime','open','high','low','close','volume','revision']) OR (SELECT count(*) FROM jsonb_object_keys(r))<>8 OR jsonb_typeof(r->'open') IS DISTINCT FROM 'number' OR jsonb_typeof(r->'high') IS DISTINCT FROM 'number' OR jsonb_typeof(r->'low') IS DISTINCT FROM 'number' OR jsonb_typeof(r->'close') IS DISTINCT FROM 'number' OR jsonb_typeof(r->'revision') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Malformed candle';END IF;
  IF NOT coalesce(r->>'openTime'~'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$',false) OR NOT coalesce(r->>'endTime'~'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$',false) THEN RAISE EXCEPTION 'Canonical UTC timestamps required';END IF;
  t:=(r->>'openTime')::timestamptz;e:=(r->>'endTime')::timestamptz;
  IF t<'2000-01-01'::timestamptz OR e>clock_timestamp() OR e<>t+make_interval(secs=>w) OR mod(extract(epoch from t),w)<>0 THEN RAISE EXCEPTION 'Invalid candle boundary';END IF;
  IF (s.volume_type IN ('none','unknown') AND r->'volume' IS DISTINCT FROM 'null'::jsonb) OR (s.volume_type IN ('tick','actual') AND jsonb_typeof(r->'volume') IS DISTINCT FROM 'number') THEN RAISE EXCEPTION 'Incompatible volume';END IF;
  INSERT INTO psp_history_v2.import_stage VALUES(p_job,t,e,(r->>'open')::numeric,(r->>'high')::numeric,(r->>'low')::numeric,(r->>'close')::numeric,(r->>'volume')::numeric,r->>'revision') ON CONFLICT(job_id,open_time) DO NOTHING;
  SELECT * INTO STRICT prior FROM psp_history_v2.import_stage WHERE job_id=p_job AND open_time=t;
  IF ROW(prior.end_time,prior.open_price,prior.high_price,prior.low_price,prior.close_price,prior.volume,prior.source_revision) IS DISTINCT FROM ROW(e,(r->>'open')::numeric,(r->>'high')::numeric,(r->>'low')::numeric,(r->>'close')::numeric,(r->>'volume')::numeric,r->>'revision') THEN RAISE EXCEPTION 'Conflicting duplicate candle';END IF;
 END LOOP;
 INSERT INTO psp_history_v2.import_batches(job_id,offset_rows,row_count,payload_sha256) VALUES(p_job,p_offset,n,sha);
 UPDATE psp_history_v2.import_jobs SET processed_rows=processed_rows+n WHERE id=p_job RETURNING * INTO j;RETURN j;
END$$;
CREATE FUNCTION psp_history_v2.finish_import(p_job bigint) RETURNS psp_history_v2.import_jobs
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE j psp_history_v2.import_jobs%ROWTYPE;s psp_history_v2.series%ROWTYPE;n integer;
BEGIN
 IF NOT pg_try_advisory_xact_lock(77120261207::bigint) THEN RAISE EXCEPTION 'Archive busy' USING ERRCODE='55P03';END IF;
 SELECT * INTO STRICT j FROM psp_history_v2.import_jobs WHERE id=p_job FOR UPDATE;
 SELECT * INTO STRICT s FROM psp_history_v2.series WHERE id=j.series_id FOR UPDATE;
 IF s.rights_state<>'approved' THEN RAISE EXCEPTION 'Storage rights revoked';END IF;
 IF j.state='committed' THEN RETURN j;END IF;
 IF j.state<>'staging' OR j.processed_rows<>j.expected_rows THEN RAISE EXCEPTION 'Import incomplete';END IF;
 IF EXISTS(SELECT 1 FROM psp_history_v2.import_stage a JOIN psp_history_v2.candles c ON c.series_id=j.series_id AND c.open_time=a.open_time WHERE a.job_id=p_job AND ROW(c.end_time,c.open_price,c.high_price,c.low_price,c.close_price,c.volume,c.source_revision,c.is_closed,c.is_incomplete) IS DISTINCT FROM ROW(a.end_time,a.open_price,a.high_price,a.low_price,a.close_price,a.volume,a.source_revision,true,false)) THEN RAISE EXCEPTION 'Conflict with permanent candle';END IF;
 IF (SELECT count(*) FROM psp_history_v2.candles)+(SELECT count(*) FROM psp_gold_archive.candles)+(SELECT count(*) FROM psp_market_archive.candles)+(SELECT count(*) FROM psp_history_v2.import_stage WHERE job_id=p_job)>6300000 OR pg_database_size(current_database())>=2000000000 THEN RAISE EXCEPTION 'Storage admission refused';END IF;
 INSERT INTO psp_history_v2.candles(series_id,open_time,end_time,open_price,high_price,low_price,close_price,volume,is_closed,is_incomplete,source_revision)
 SELECT j.series_id,open_time,end_time,open_price,high_price,low_price,close_price,volume,true,false,source_revision FROM psp_history_v2.import_stage WHERE job_id=p_job ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS n=ROW_COUNT;
 UPDATE psp_history_v2.import_jobs SET state='committed',finished_at=clock_timestamp(),inserted_rows=n WHERE id=p_job RETURNING * INTO j;
 DELETE FROM psp_history_v2.import_stage WHERE job_id=p_job;
 RETURN j;
END$$;
CREATE FUNCTION psp_history_v2.cancel_import(p_job bigint) RETURNS psp_history_v2.import_jobs LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE j psp_history_v2.import_jobs%ROWTYPE;
BEGIN
 SELECT * INTO STRICT j FROM psp_history_v2.import_jobs WHERE id=p_job FOR UPDATE;
 IF j.state='committed' THEN RAISE EXCEPTION 'Committed import cannot be cancelled';END IF;
 IF j.state='cancelled' THEN RETURN j;END IF;
 DELETE FROM psp_history_v2.import_stage WHERE job_id=p_job;
 UPDATE psp_history_v2.import_jobs SET state='cancelled',finished_at=clock_timestamp() WHERE id=p_job RETURNING * INTO j;RETURN j;
END$$;
ALTER TABLE psp_history_v2.import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE psp_history_v2.import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE psp_history_v2.import_stage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA psp_history_v2 FROM PUBLIC,anon,authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA psp_history_v2 FROM PUBLIC,anon,authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA psp_history_v2 FROM PUBLIC,anon,authenticated;
COMMIT;
