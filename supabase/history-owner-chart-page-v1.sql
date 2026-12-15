-- Production owner-only read connection; no data or role changes outside this API.
BEGIN;
CREATE OR REPLACE FUNCTION psp_history_v2.chart_bucket(t timestamp with time zone, tf text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO 'pg_catalog'
AS $function$
SELECT CASE tf WHEN 'W1' THEN date_trunc('week',t AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' WHEN 'MN1' THEN date_trunc('month',t AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' ELSE date_bin(make_interval(mins=>CASE tf WHEN 'D1' THEN 1440 WHEN 'H1' THEN 60 WHEN 'H2' THEN 120 WHEN 'H3' THEN 180 WHEN 'H4' THEN 240 WHEN 'H6' THEN 360 WHEN 'H8' THEN 480 WHEN 'H12' THEN 720 ELSE substring(tf from 2)::integer END),t,'2000-01-01T00:00:00Z'::timestamptz) END
$function$;

CREATE OR REPLACE FUNCTION psp_history_v2.chart_bucket_end(t timestamp with time zone, tf text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO 'pg_catalog'
AS $function$
SELECT CASE tf WHEN 'W1' THEN t+interval '168 hours' WHEN 'MN1' THEN ((t AT TIME ZONE 'UTC')+interval '1 month') AT TIME ZONE 'UTC' ELSE t+make_interval(mins=>CASE tf WHEN 'D1' THEN 1440 WHEN 'H1' THEN 60 WHEN 'H2' THEN 120 WHEN 'H3' THEN 180 WHEN 'H4' THEN 240 WHEN 'H6' THEN 360 WHEN 'H8' THEN 480 WHEN 'H12' THEN 720 ELSE substring(tf from 2)::integer END) END
$function$;

CREATE OR REPLACE FUNCTION psp_history_v2.chart_page(q jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog'
 SET work_mem TO '4MB'
 SET statement_timeout TO '12s'
AS $function$
DECLARE sym text; tf text; direction text; lo bigint; hi bigint; lim integer; c jsonb; a timestamptz; z timestamptz; s psp_history_v2.series%ROWTYPE; bases text[]; budget integer; native boolean; result jsonb; first_ms bigint; last_ms bigint; more boolean; scan_edge timestamptz; prev_ms bigint; next_ms bigint; bars jsonb; scanned integer; edge timestamptz; origin_label text;
BEGIN
 IF jsonb_typeof(q) IS DISTINCT FROM 'object' OR pg_column_size(q)>4096 OR EXISTS(SELECT 1 FROM jsonb_object_keys(q) k WHERE k NOT IN ('symbol','target','start','end','limit','direction','cursor')) THEN RAISE EXCEPTION 'Invalid central historical request' USING ERRCODE='22023';END IF;
 sym:=q->>'symbol';tf:=q->>'target';direction:=q->>'direction';
 IF sym IS NULL OR sym !~ '^[A-Z0-9._-]{1,32}$' OR tf IS NULL OR tf NOT IN ('M1','M2','M3','M5','M10','M15','M20','M30','M45','H1','H2','H3','H4','H6','H8','H12','D1','W1','MN1') OR direction IS NULL OR direction NOT IN ('backward','forward') OR EXISTS(SELECT 1 FROM unnest(ARRAY['start','end','limit']) k WHERE jsonb_typeof(q->k) IS DISTINCT FROM 'number' OR coalesce(q->>k,'') !~ '^[0-9]{1,15}$') THEN RAISE EXCEPTION 'Invalid central historical request' USING ERRCODE='22023';END IF;
 lo:=(q->>'start')::bigint;hi:=(q->>'end')::bigint;
 IF (q->>'limit')::bigint NOT BETWEEN 1 AND 1000 OR lo<946684800000 OR hi<=lo OR hi>extract(epoch FROM now())*1000 THEN RAISE EXCEPTION 'Invalid central historical range' USING ERRCODE='22023'; END IF;
 lim:=(q->>'limit')::integer;
 a:=to_timestamp(lo::double precision/1000);z:=to_timestamp(hi::double precision/1000);
 bases:=CASE tf WHEN 'M1' THEN ARRAY['M1'] WHEN 'M2' THEN ARRAY['M2','M1'] WHEN 'M3' THEN ARRAY['M3','M1'] WHEN 'M5' THEN ARRAY['M5','M1'] WHEN 'M10' THEN ARRAY['M10','M5','M2','M1'] WHEN 'M15' THEN ARRAY['M15','M5','M3','M1'] WHEN 'M20' THEN ARRAY['M5','M10','M2','M1'] WHEN 'M30' THEN ARRAY['M30','M15','M10','M5','M3','M2','M1'] WHEN 'M45' THEN ARRAY['M45','M15','M5','M3','M1'] WHEN 'H1' THEN ARRAY['H1','M30','M15','M10','M5','M1'] WHEN 'H2' THEN ARRAY['H2','H1','M30','M15','M5','M1'] WHEN 'H3' THEN ARRAY['H3','H1','M30','M15','M5','M1'] WHEN 'H4' THEN ARRAY['H4','H2','H1','M30','M15','M5','M1'] WHEN 'H6' THEN ARRAY['H6','H3','H2','H1','M30','M15','M5','M1'] WHEN 'H8' THEN ARRAY['H8','H4','H2','H1','M30','M15','M5','M1'] WHEN 'H12' THEN ARRAY['H12','H6','H4','H3','H2','H1','M30','M15','M5','M1'] WHEN 'D1' THEN ARRAY['D1','H12','H8','H6','H4','H3','H2','H1','M30','M15','M5','M1'] WHEN 'W1' THEN ARRAY['W1','D1','H12','H4','H1','M30','M5','M1'] ELSE ARRAY['MN1','D1','H12','H4','H1','M30','M5','M1'] END;
 c:=q->'cursor';
 IF c IS NOT NULL AND c<>'null'::jsonb THEN
  IF jsonb_typeof(c) IS DISTINCT FROM 'object' OR c->>'symbol' IS DISTINCT FROM sym OR c->>'target' IS DISTINCT FROM tf OR c->>'direction' IS DISTINCT FROM direction OR c->'rangeStart' IS DISTINCT FROM q->'start' OR c->'rangeEnd' IS DISTINCT FROM q->'end' OR coalesce(c->>'seriesId','') !~ '^[0-9]{1,15}$' OR coalesce(c->>'time','') !~ '^[0-9]{1,15}$' OR (c->>'time')::bigint<=lo OR (c->>'time')::bigint>=hi THEN RAISE EXCEPTION 'Invalid central cursor' USING ERRCODE='22023'; END IF;
  IF direction='backward' THEN z:=to_timestamp((c->>'time')::double precision/1000); ELSE a:=to_timestamp((c->>'time')::double precision/1000);END IF;
 END IF;
 SELECT x.* INTO s FROM psp_history_v2.series x WHERE x.instrument=sym AND x.origin='native' AND x.source_timezone='UTC' AND x.timeframe=ANY(bases)
 AND (x.rights_state='approved' OR (x.rights_state='direct-product' AND x.collection_provider='biquote' AND x.rights_evidence_ref='https://api.biquote.io/terms.html'))
 AND (c IS NULL OR c='null'::jsonb OR x.id=(c->>'seriesId')::bigint)
 AND EXISTS(SELECT 1 FROM psp_history_v2.candles v WHERE v.series_id=x.id AND v.is_closed AND NOT v.is_incomplete)
 ORDER BY CASE WHEN x.rights_state='approved' THEN 0 ELSE 1 END,array_position(bases,x.timeframe),x.id LIMIT 1;
 IF NOT FOUND THEN
  IF c IS NOT NULL AND c<>'null'::jsonb THEN RAISE EXCEPTION 'Access denied' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('symbol',sym,'target',tf,'state','permission-blocked-or-unavailable','seriesId',NULL,'sourceResolution',NULL,'bars','[]'::jsonb,'continuityGuaranteed',false,'previousCursor',NULL,'nextCursor',NULL);
 END IF;
 native:=s.timeframe=tf;origin_label:=CASE WHEN native THEN 'native' ELSE 'aggregated' END;
 -- Native paging uses primary-key order. Derived paging consumes a bounded source
 -- window, discards the clipped edge bucket, and resumes at its full boundary.
 budget:=CASE WHEN native THEN lim ELSE least(50000,greatest(1000,(lim+2)*CASE WHEN tf='MN1' THEN 44640 WHEN tf='W1' THEN 10080 ELSE extract(epoch FROM(psp_history_v2.chart_bucket_end(psp_history_v2.chart_bucket(a,tf),tf)-psp_history_v2.chart_bucket(a,tf)))::integer/60 END)) END;
 WITH raw AS MATERIALIZED (
  SELECT v.open_time,v.end_time,v.open_price,v.high_price,v.low_price,v.close_price,v.volume,v.source_revision,
  CASE WHEN native THEN v.open_time ELSE psp_history_v2.chart_bucket(v.open_time,tf) END bucket
  FROM (
   (SELECT v.* FROM psp_history_v2.candles v WHERE direction='backward' AND v.series_id=s.id AND v.is_closed AND NOT v.is_incomplete AND v.open_time>=a AND v.open_time<z AND v.end_time<=z ORDER BY v.open_time DESC LIMIT budget+1)
   UNION ALL
   (SELECT v.* FROM psp_history_v2.candles v WHERE direction='forward' AND v.series_id=s.id AND v.is_closed AND NOT v.is_incomplete AND v.open_time>=a AND v.open_time<z AND v.end_time<=z ORDER BY v.open_time ASC LIMIT budget+1)
  ) v
 ), bounds AS (
  SELECT count(*) n,CASE WHEN direction='backward' THEN min(bucket) ELSE max(bucket) END e FROM raw
 ), grouped AS (
  SELECT r.bucket,CASE WHEN native THEN max(r.end_time) ELSE psp_history_v2.chart_bucket_end(r.bucket,tf) END AS end_at,
   (array_agg(r.open_price ORDER BY r.open_time))[1] o,max(r.high_price) h,min(r.low_price) l,(array_agg(r.close_price ORDER BY r.open_time DESC))[1] cl,
   sum(r.volume) v,CASE WHEN native THEN min(r.source_revision) ELSE 'utc-observed-aggregate-v1' END rev
  FROM raw r CROSS JOIN bounds b
  WHERE (native OR b.n<=budget OR r.bucket<>b.e) AND r.bucket>=a GROUP BY r.bucket
 ), eligible AS (
  SELECT * FROM grouped WHERE end_at<=z
 ), page AS (
  SELECT * FROM eligible ORDER BY CASE WHEN direction='backward' THEN bucket END DESC,CASE WHEN direction='forward' THEN bucket END ASC LIMIT lim
 )
 SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('instrument',s.instrument,'resolution',tf,'provider',s.collection_provider,'upstreamSource',s.upstream_source,'priceBasis',s.price_basis,'calendarId',s.calendar_id,'sourceTimezone',s.source_timezone,'sourceSymbol',s.source_symbol,'volumeType',s.volume_type,'openTime',(extract(epoch FROM bucket)*1000)::bigint,'endTime',(extract(epoch FROM end_at)*1000)::bigint,'open',o,'high',h,'low',l,'close',cl,'volume',v,'closed',true,'completion',CASE WHEN native THEN 'closed' ELSE 'observed' END,'origin',origin_label,'revision',rev) ORDER BY bucket) FROM page),'[]'::jsonb),
 (SELECT (extract(epoch FROM min(bucket))*1000)::bigint FROM page),(SELECT (extract(epoch FROM max(end_at))*1000)::bigint FROM page),(SELECT count(*)>lim FROM eligible),b.n,b.e
 INTO bars,first_ms,last_ms,more,scanned,edge FROM bounds b;
 IF direction='backward' THEN
  IF more AND first_ms IS NOT NULL THEN prev_ms:=first_ms;
  ELSIF NOT native AND scanned>budget THEN prev_ms:=(extract(epoch FROM psp_history_v2.chart_bucket_end(edge,tf))*1000)::bigint; END IF;
  IF c IS NOT NULL AND c<>'null'::jsonb THEN next_ms:=last_ms; END IF;
 ELSE
  IF more AND last_ms IS NOT NULL THEN next_ms:=last_ms;
  ELSIF NOT native AND scanned>budget THEN next_ms:=(extract(epoch FROM edge)*1000)::bigint; END IF;
  IF c IS NOT NULL AND c<>'null'::jsonb THEN prev_ms:=first_ms; END IF;
 END IF;
 RETURN jsonb_build_object('symbol',sym,'target',tf,'seriesId',s.id,'provider',s.collection_provider,'upstreamSource',s.upstream_source,'priceBasis',s.price_basis,'calendarId',s.calendar_id,'sourceSymbol',s.source_symbol,'volumeType',s.volume_type,'sourceTimezone',s.source_timezone,'rightsState',s.rights_state,'rangeStart',lo,'rangeEnd',hi,'sourceResolution',s.timeframe,'origin',origin_label,'state',CASE WHEN jsonb_array_length(bars)>0 THEN 'partial-coverage' ELSE 'no-observations-in-window' END,'bars',bars,'continuityGuaranteed',false,'sessionCompletenessVerified',false,
 'previousCursor',CASE WHEN prev_ms>lo AND prev_ms<hi AND prev_ms<extract(epoch FROM z)*1000 THEN jsonb_build_object('seriesId',s.id,'symbol',sym,'target',tf,'rangeStart',lo,'rangeEnd',hi,'direction','backward','time',prev_ms) END,
 'nextCursor',CASE WHEN next_ms>lo AND next_ms<hi AND next_ms>extract(epoch FROM a)*1000 THEN jsonb_build_object('seriesId',s.id,'symbol',sym,'target',tf,'rangeStart',lo,'rangeEnd',hi,'direction','forward','time',next_ms) END);
END $function$;

CREATE OR REPLACE FUNCTION psp_history_admin.read_chart_page(q jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
 IF auth.uid() IS NULL OR psp_chart_security.is_owner_session() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Access denied' USING ERRCODE='42501'; END IF;
 RETURN psp_history_v2.chart_page(q);
END $function$;

CREATE OR REPLACE FUNCTION public.psp_central_chart_page_v1(q jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$SELECT psp_history_admin.read_chart_page(q)$function$;

CREATE OR REPLACE FUNCTION public.psp_central_chart_available_v1()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$SELECT psp_chart_security.is_owner_session()$function$;

REVOKE ALL ON FUNCTION psp_history_v2.chart_bucket(timestamptz,text),psp_history_v2.chart_bucket_end(timestamptz,text),psp_history_v2.chart_page(jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION psp_history_admin.read_chart_page(jsonb),public.psp_central_chart_page_v1(jsonb),public.psp_central_chart_available_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION psp_history_admin.read_chart_page(jsonb),public.psp_central_chart_page_v1(jsonb),public.psp_central_chart_available_v1() TO authenticated;
COMMIT;
