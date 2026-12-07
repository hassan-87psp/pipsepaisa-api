-- Candidate shadow schema only. Do NOT run against production automatically.
-- Existing psp_gold_archive and psp_market_archive are deliberately untouched.
BEGIN;
CREATE SCHEMA psp_history_v2;
REVOKE ALL ON SCHEMA psp_history_v2 FROM PUBLIC;
CREATE TABLE psp_history_v2.series (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 collection_provider text NOT NULL CHECK(length(collection_provider) BETWEEN 1 AND 80),
 upstream_source text NOT NULL CHECK(length(upstream_source) BETWEEN 1 AND 120),
 instrument text NOT NULL CHECK(length(instrument) BETWEEN 1 AND 80),
 source_symbol text NOT NULL CHECK(length(source_symbol) BETWEEN 1 AND 80),
 timeframe text NOT NULL CHECK(timeframe IN ('M1','M2','M3','M5','M10','M15','M30','M45','H1','H2','H3','H4','H6','H8','H12','D1','W1','MN1')),
 price_basis text NOT NULL CHECK(price_basis IN ('bid','ask','midpoint','trade','provider-ohlc','unknown')),
 source_timezone text NOT NULL CHECK(length(source_timezone) BETWEEN 1 AND 80),
 volume_type text NOT NULL CHECK(volume_type IN ('tick','actual','none','unknown')),
 calendar_id text NOT NULL CHECK(length(calendar_id) BETWEEN 1 AND 120),
 origin text NOT NULL CHECK(origin IN ('native','aggregated')),
 rights_state text NOT NULL DEFAULT 'unverified' CHECK(rights_state IN ('unverified','approved','revoked')),
 rights_evidence_ref text,
 CHECK(rights_state<>'approved' OR (length(btrim(coalesce(rights_evidence_ref,'')))>0 AND upstream_source NOT IN ('unknown','not-reported') AND price_basis<>'unknown' AND source_timezone<>'unknown' AND calendar_id<>'unknown')),
 UNIQUE(collection_provider,upstream_source,instrument,source_symbol,timeframe,price_basis,source_timezone,volume_type,calendar_id,origin)
);
CREATE TABLE psp_history_v2.candles (
 series_id bigint NOT NULL REFERENCES psp_history_v2.series(id),
 open_time timestamptz NOT NULL,
 end_time timestamptz NOT NULL,
 open_price numeric NOT NULL,
 high_price numeric NOT NULL,
 low_price numeric NOT NULL,
 close_price numeric NOT NULL,
 volume numeric,
 is_closed boolean NOT NULL,
 is_incomplete boolean NOT NULL,
 source_revision text NOT NULL CHECK(length(source_revision) BETWEEN 1 AND 160),
 collected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(series_id,open_time),
 CHECK(isfinite(open_time) AND isfinite(end_time) AND end_time>open_time),
 CHECK(NOT (is_closed AND is_incomplete)),
 CHECK(open_price>0 AND high_price>0 AND low_price>0 AND close_price>0),
 CHECK(open_price::text NOT IN ('NaN','Infinity','-Infinity') AND high_price::text NOT IN ('NaN','Infinity','-Infinity') AND low_price::text NOT IN ('NaN','Infinity','-Infinity') AND close_price::text NOT IN ('NaN','Infinity','-Infinity')),
 CHECK(high_price>=greatest(open_price,low_price,close_price) AND low_price<=least(open_price,high_price,close_price)),
 CHECK(volume IS NULL OR (volume>=0 AND volume::text NOT IN ('NaN','Infinity','-Infinity')))
);
CREATE FUNCTION psp_history_v2.guard_candle_write() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
DECLARE s psp_history_v2.series%ROWTYPE;
BEGIN
 SELECT * INTO STRICT s FROM psp_history_v2.series WHERE id=NEW.series_id FOR SHARE;
 IF s.rights_state<>'approved' THEN RAISE EXCEPTION 'Series storage rights are not approved'; END IF;
 IF s.volume_type IN ('unknown','none') AND NEW.volume IS NOT NULL THEN RAISE EXCEPTION 'Undocumented volume'; END IF;
 IF s.volume_type IN ('tick','actual') AND NEW.volume IS NULL THEN RAISE EXCEPTION 'Reported volume required'; END IF;
 IF NEW.is_closed AND NEW.end_time>NEW.collected_at THEN RAISE EXCEPTION 'Future closed candle'; END IF;
 IF TG_OP='UPDATE' THEN
  IF OLD.series_id<>NEW.series_id OR OLD.open_time<>NEW.open_time THEN RAISE EXCEPTION 'Immutable candle identity'; END IF;
  IF OLD.is_closed THEN RAISE EXCEPTION 'Closed candle immutable; correction workflow required'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_candle_write BEFORE INSERT OR UPDATE ON psp_history_v2.candles FOR EACH ROW EXECUTE FUNCTION psp_history_v2.guard_candle_write();
CREATE FUNCTION psp_history_v2.guard_series_identity() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,psp_history_v2 AS $$
BEGIN
 IF ROW(OLD.collection_provider,OLD.upstream_source,OLD.instrument,OLD.source_symbol,OLD.timeframe,OLD.price_basis,OLD.source_timezone,OLD.volume_type,OLD.calendar_id,OLD.origin)
 IS DISTINCT FROM ROW(NEW.collection_provider,NEW.upstream_source,NEW.instrument,NEW.source_symbol,NEW.timeframe,NEW.price_basis,NEW.source_timezone,NEW.volume_type,NEW.calendar_id,NEW.origin) THEN RAISE EXCEPTION 'Create a separate series for a different source identity'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_series_identity BEFORE UPDATE ON psp_history_v2.series FOR EACH ROW EXECUTE FUNCTION psp_history_v2.guard_series_identity();
ALTER TABLE psp_history_v2.series ENABLE ROW LEVEL SECURITY;
ALTER TABLE psp_history_v2.candles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA psp_history_v2 FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA psp_history_v2 FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA psp_history_v2 FROM PUBLIC;
-- No public Data API exposure, no runtime grants or read/write policies yet.
-- Existing records stay in legacy archives. Do not invent original upstream identities.
COMMIT;
