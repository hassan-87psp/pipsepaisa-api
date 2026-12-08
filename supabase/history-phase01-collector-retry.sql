-- Reviewed candidate only. Apply after backup/restore and migration gate.
BEGIN;
CREATE SCHEMA psp_collector_control;
REVOKE ALL ON SCHEMA psp_collector_control FROM PUBLIC,anon,authenticated;
CREATE FUNCTION psp_collector_control.has_room(p_bytes bigint) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$SELECT p_bytes>=0 AND p_bytes<2000000000$$;
CREATE FUNCTION psp_collector_control.total_rows() RETURNS bigint LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $total_rows$
DECLARE total bigint; central bigint;
BEGIN
 SELECT (SELECT count(*) FROM psp_gold_archive.candles)+(SELECT count(*) FROM psp_market_archive.candles) INTO total;
 IF to_regclass('psp_history_v2.candles') IS NOT NULL THEN
  EXECUTE 'SELECT count(*) FROM psp_history_v2.candles' INTO central;
  total:=total+central;
 END IF;
 RETURN total;
END;
$total_rows$;
CREATE FUNCTION psp_collector_control.retry_delay(p_failures integer,p_category text,p_retry_after text,p_now timestamptz,p_jitter integer) RETURNS interval
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE seconds numeric; retry_seconds numeric:=0;
BEGIN
 IF p_failures IS NULL OR p_failures<1 OR p_failures>16 OR p_jitter IS NULL OR p_jitter<0 OR p_jitter>60 OR p_now IS NULL THEN RAISE EXCEPTION 'Invalid retry parameters';END IF;
 seconds:=least(21600,300*power(2::numeric,least(p_failures-1,7)))+p_jitter;
 IF p_category='rate-limit' THEN seconds:=greatest(seconds,900);END IF;
 IF p_retry_after IS NOT NULL AND length(p_retry_after)<=80 THEN
  IF p_retry_after ~ '^[0-9]{1,9}$' THEN retry_seconds:=p_retry_after::numeric;
  ELSIF p_retry_after ~ '^[A-Za-z]{3}, [0-9]{2} [A-Za-z]{3} [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$' AND pg_input_is_valid(p_retry_after,'timestamp with time zone') THEN retry_seconds:=greatest(0,extract(epoch from(p_retry_after::timestamptz-p_now)));END IF;
 END IF;
 -- Respect a valid provider Retry-After even when longer than local backoff.
 RETURN make_interval(secs=>greatest(seconds,retry_seconds)::double precision);
END$$;
ALTER TABLE psp_gold_archive.collection_state ADD COLUMN consecutive_failures integer NOT NULL DEFAULT 0 CHECK(consecutive_failures BETWEEN 0 AND 16), ADD COLUMN last_failure_at timestamptz, ADD COLUMN next_eligible_at timestamptz NOT NULL DEFAULT '-infinity', ADD COLUMN failure_category text, ADD COLUMN last_success_at timestamptz, ADD COLUMN last_success_inserted integer;
ALTER TABLE psp_market_archive.series ADD COLUMN consecutive_failures integer NOT NULL DEFAULT 0 CHECK(consecutive_failures BETWEEN 0 AND 16), ADD COLUMN last_failure_at timestamptz, ADD COLUMN next_eligible_at timestamptz NOT NULL DEFAULT '-infinity', ADD COLUMN failure_category text, ADD COLUMN last_success_at timestamptz, ADD COLUMN last_success_inserted integer;
CREATE FUNCTION psp_collector_control.record_result() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE code integer; hdr jsonb; ra text; category text; observed timestamptz;
BEGIN
 IF OLD.pending_id IS NULL OR NEW.pending_id IS NOT NULL OR NEW.last_result_at IS NULL THEN RETURN NEW; END IF;
 observed:=NEW.last_result_at;
 IF NEW.last_status IN ('ok','empty') THEN NEW.consecutive_failures:=0;NEW.next_eligible_at:='-infinity';NEW.failure_category:=NULL;NEW.last_success_at:=observed;NEW.last_success_inserted:=NEW.inserted_last;RETURN NEW;END IF;
 IF NEW.last_status='storage-cap' THEN NEW.next_eligible_at:=observed+interval '5 minutes';RETURN NEW;END IF;
 IF NEW.last_status='http-error' THEN
  SELECT status_code,headers INTO code,hdr FROM net._http_response WHERE id=OLD.pending_id ORDER BY created DESC LIMIT 1;
  IF jsonb_typeof(hdr)='object' THEN SELECT value INTO ra FROM jsonb_each_text(hdr) WHERE lower(key)='retry-after' LIMIT 1;END IF;
 END IF;
 category:=CASE WHEN code=429 THEN 'rate-limit' WHEN code=503 THEN 'provider-unavailable' WHEN NEW.last_status='response-timeout' THEN 'timeout' WHEN NEW.last_status LIKE 'invalid-%' THEN 'invalid-response' ELSE 'transport-or-provider' END;
 NEW.consecutive_failures:=least(16,OLD.consecutive_failures+1);
 NEW.last_failure_at:=observed;NEW.failure_category:=category;
 NEW.next_eligible_at:=observed+psp_collector_control.retry_delay(NEW.consecutive_failures,category,ra,observed,floor(random()*61)::integer);
 RETURN NEW;
END$$;
CREATE TRIGGER psp_collector_retry_result BEFORE UPDATE ON psp_gold_archive.collection_state FOR EACH ROW EXECUTE FUNCTION psp_collector_control.record_result();
CREATE TRIGGER psp_collector_retry_result BEFORE UPDATE ON psp_market_archive.series FOR EACH ROW EXECUTE FUNCTION psp_collector_control.record_result();
CREATE OR REPLACE FUNCTION psp_gold_archive.collect_tick()
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
declare s record; r record; p jsonb; b jsonb; t timestamptz; o numeric; h numeric; l numeric; c numeric; v bigint; src text; n integer; added integer; total bigint; queued integer:=0; processed integer:=0;
begin
 if not pg_try_advisory_xact_lock(77120261207::bigint) then return jsonb_build_object('status','busy');end if;
 select psp_collector_control.total_rows() into total;
 for s in select st.*,case interval_key when '1m' then 60 when '5m' then 300 when '15m' then 900 when '30m' then 1800 when '1h' then 3600 when '4h' then 14400 else 86400 end as width from psp_gold_archive.collection_state st order by interval_key loop
  if s.pending_id is not null then
   select status_code,timed_out,error_msg,content into r from net._http_response where id=s.pending_id order by created desc limit 1;
   if found then
    added:=0;
    if r.status_code=200 and not coalesce(r.timed_out,false) and r.content is json object and octet_length(r.content)<=1024000 then
     p:=r.content::jsonb;
     if p->>'symbol'='XAUUSD' and p->>'interval'=s.interval_key and jsonb_typeof(p->'bars')='array' then
      if jsonb_array_length(p->'bars')<=1001 then
       for b in select value from jsonb_array_elements(p->'bars') loop
        exit when total>=6300000 or NOT psp_collector_control.has_room(pg_database_size(current_database()));
        if b->'isOpen' is distinct from 'false'::jsonb or coalesce(b->'partial','false'::jsonb) is distinct from 'false'::jsonb or not coalesce(b->>'openTime' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$',false) or not coalesce(pg_input_is_valid(b->>'openTime','timestamp with time zone'),false) or jsonb_typeof(b->'open') is distinct from 'number' or jsonb_typeof(b->'high') is distinct from 'number' or jsonb_typeof(b->'low') is distinct from 'number' or jsonb_typeof(b->'close') is distinct from 'number' then continue;end if;
        t:=(b->>'openTime')::timestamptz;o:=(b->>'open')::numeric;h:=(b->>'high')::numeric;l:=(b->>'low')::numeric;c:=(b->>'close')::numeric;
        if t<='2000-01-01'::timestamptz or mod(extract(epoch from t),s.width)<>0 or t+make_interval(secs=>s.width)>now() or least(o,h,l,c)<=0 or greatest(o,h,l,c)>=1000000 or h<greatest(o,l,c) or l>least(o,h,c) then continue;end if;
        v:=null;if jsonb_typeof(b->'tickVolume')='number' and pg_input_is_valid(b->>'tickVolume','bigint') then v:=(b->>'tickVolume')::bigint;if v<0 then continue;end if;end if;
        src:=case when jsonb_typeof(b->'source')='string' and char_length(b->>'source') between 1 and 120 then b->>'source' else 'not-reported' end;
        insert into psp_gold_archive.candles(interval_key,open_time,open_price,high_price,low_price,close_price,tick_volume,upstream_source) values(s.interval_key,t,o,h,l,c,v,src) on conflict do nothing;
        get diagnostics n=row_count;added:=added+n;total:=total+n;
       end loop;
       update psp_gold_archive.collection_state set pending_id=null,last_result_at=now(),last_status=case when total>=6300000 or NOT psp_collector_control.has_room(pg_database_size(current_database())) then 'storage-cap' else 'ok' end,inserted_last=added where interval_key=s.interval_key;
      else update psp_gold_archive.collection_state set pending_id=null,last_result_at=now(),last_status='invalid-count',inserted_last=0 where interval_key=s.interval_key;end if;
     else update psp_gold_archive.collection_state set pending_id=null,last_result_at=now(),last_status='invalid-series',inserted_last=0 where interval_key=s.interval_key;end if;
    else update psp_gold_archive.collection_state set pending_id=null,last_result_at=now(),last_status='http-error',inserted_last=0 where interval_key=s.interval_key;end if;
    processed:=processed+1;
   elsif s.requested_at<now()-interval '10 minutes' then
    update psp_gold_archive.collection_state set pending_id=null,last_result_at=now(),last_status='response-timeout',inserted_last=0 where interval_key=s.interval_key;
   end if;
  end if;
  if total<6300000 and psp_collector_control.has_room(pg_database_size(current_database())) and (s.requested_at is null or s.requested_at<=now()-make_interval(secs=>greatest(300,s.width))) and exists(select 1 from psp_gold_archive.collection_state where interval_key=s.interval_key and pending_id is null and next_eligible_at<=now()) then
   update psp_gold_archive.collection_state set pending_id=net.http_get(url:='https://biquote.io/api/XAUUSD/ohlc',params:=jsonb_build_object('interval',s.interval_key,'limit','1000'),timeout_milliseconds:=10000),requested_at=now() where interval_key=s.interval_key;queued:=queued+1;
  end if;
 end loop;
 return jsonb_build_object('queued',queued,'processed',processed,'total',total,'storage_cap',total>=6300000 or NOT psp_collector_control.has_room(pg_database_size(current_database())));
end $function$;

-- psp_market_archive.collect_tick md5 4b7f052291e2b54c0b898c71a60d73af
CREATE OR REPLACE FUNCTION psp_market_archive.collect_tick()
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare s record;res jsonb;queued integer:=0;processed integer:=0;total bigint;
begin
 if not pg_try_advisory_xact_lock(77120261207::bigint) then return jsonb_build_object('status','busy');end if;
 for s in select * from psp_market_archive.series where enabled and pending_id is not null loop
 res:=psp_market_archive.ingest_response(s.pending_id,s.symbol,s.interval_key);
 if res->>'status'='pending' and s.requested_at>now()-interval '10 minutes' then continue;end if;
 update psp_market_archive.series set pending_id=null,last_result_at=now(),last_status=case when res->>'status'='pending' then 'response-timeout' else res->>'status' end,inserted_last=coalesce((res->>'inserted')::integer,0) where symbol=s.symbol and interval_key=s.interval_key;processed:=processed+1;
 end loop;
 select psp_collector_control.total_rows() into total;
 if total<6300000 and psp_collector_control.has_room(pg_database_size(current_database())) then
 for s in select * from psp_market_archive.series where enabled and pending_id is null and next_eligible_at<=now() and (requested_at is null or requested_at<=now()-case interval_key when '1m' then interval '5 minutes' when '5m' then interval '5 minutes' when '15m' then interval '15 minutes' when '30m' then interval '30 minutes' when '1h' then interval '1 hour' when '4h' then interval '4 hours' else interval '1 day' end) order by requested_at nulls first,symbol,interval_key limit 8 loop
 update psp_market_archive.series set pending_id=net.http_get(url:='https://biquote.io/api/'||s.symbol||'/ohlc',params:=jsonb_build_object('interval',s.interval_key,'limit','1000'),timeout_milliseconds:=10000),requested_at=now() where symbol=s.symbol and interval_key=s.interval_key;queued:=queued+1;
 end loop;end if;
 return jsonb_build_object('queued',queued,'processed',processed,'total',total,'storage_cap',total>=6300000 or NOT psp_collector_control.has_room(pg_database_size(current_database())));
end $function$;

-- psp_market_archive.ingest_response md5 1d37de4f1c59ed3adf8ea14079cb0650
CREATE OR REPLACE FUNCTION psp_market_archive.ingest_response(p_id bigint, p_symbol text, p_interval text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare p jsonb;r record;w integer;room bigint;added integer;
begin
 if not pg_catalog.pg_try_advisory_xact_lock(77120261207::bigint) then return jsonb_build_object('status','busy','inserted',0);end if;
 if not exists(select 1 from psp_market_archive.series where symbol=p_symbol and interval_key=p_interval and enabled) then return jsonb_build_object('status','disabled','inserted',0);end if;
 w:=case p_interval when '1m' then 60 when '5m' then 300 when '15m' then 900 when '30m' then 1800 when '1h' then 3600 when '4h' then 14400 when '1d' then 86400 end;
 select greatest(0,6300000-psp_collector_control.total_rows()) into room;
 if room=0 or NOT psp_collector_control.has_room(pg_database_size(current_database())) then return jsonb_build_object('status','storage-cap','inserted',0);end if;
 select status_code,timed_out,content into r from net._http_response where id=p_id order by created desc limit 1;
 if not found then return jsonb_build_object('status','pending','inserted',0);end if;
 if r.status_code is distinct from 200 or coalesce(r.timed_out,false) or not coalesce(r.content is json object,false) or octet_length(r.content)>1024000 then return jsonb_build_object('status','http-error','inserted',0);end if;
 p:=r.content::jsonb;
 if p->>'symbol' is distinct from p_symbol or p->>'interval' is distinct from p_interval or jsonb_typeof(p->'bars') is distinct from 'array' then return jsonb_build_object('status','invalid-series','inserted',0);end if;
 if jsonb_array_length(p->'bars')>1001 then return jsonb_build_object('status','invalid-count','inserted',0);end if;
 with raw as materialized (select b from jsonb_array_elements(p->'bars') b where b->'isOpen'='false'::jsonb and coalesce(b->'partial','false'::jsonb)='false'::jsonb and b->>'openTime' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$' and pg_input_is_valid(b->>'openTime','timestamp with time zone') and jsonb_typeof(b->'open')='number' and jsonb_typeof(b->'high')='number' and jsonb_typeof(b->'low')='number' and jsonb_typeof(b->'close')='number'),
 typed as materialized (select (b->>'openTime')::timestamptz t,(b->>'open')::numeric o,(b->>'high')::numeric h,(b->>'low')::numeric l,(b->>'close')::numeric c,case when jsonb_typeof(b->'tickVolume')='number' and pg_input_is_valid(b->>'tickVolume','bigint') then (b->>'tickVolume')::bigint end v,case when jsonb_typeof(b->'source')='string' and char_length(b->>'source') between 1 and 120 then b->>'source' else 'not-reported' end src from raw),
 valid as (select * from typed where t>'2000-01-01'::timestamptz and mod(extract(epoch from t),w)=0 and t+make_interval(secs=>w)<=now() and least(o,h,l,c)>0 and greatest(o,h,l,c)<100000000 and h>=greatest(o,l,c) and l<=least(o,h,c) and (v is null or v>=0) and not exists(select 1 from psp_market_archive.candles x where x.symbol=p_symbol and x.interval_key=p_interval and x.open_time=t) order by t desc limit least(room,1000))
 insert into psp_market_archive.candles(symbol,interval_key,open_time,open_price,high_price,low_price,close_price,tick_volume,upstream_source) select p_symbol,p_interval,t,o,h,l,c,v,src from valid on conflict do nothing;
 get diagnostics added=row_count;
 return jsonb_build_object('status',case when jsonb_array_length(p->'bars')=0 then 'empty' else 'ok' end,'inserted',added);
end $function$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA psp_collector_control FROM PUBLIC,anon,authenticated;
COMMIT;
