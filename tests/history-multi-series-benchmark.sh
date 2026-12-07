#!/usr/bin/env bash
set -euo pipefail
# Synthetic-only multi-series benchmark; never use a production connection.
[[ "${PGHOST:-}" == "127.0.0.1" && "${PGDATABASE:-}" == "history_fixture" && "${PGUSER:-}" == "postgres" ]] || exit 1
[[ -n "${PG_CONTAINER:-}" && "$(docker inspect --format '{{.Config.Image}}' "$PG_CONTAINER")" == 'postgres:17.6' ]] || exit 1
psql -X -v ON_ERROR_STOP=1 -f tests/history-shadow-schema.sql
psql -X -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO psp_history_v2.series(collection_provider,upstream_source,instrument,source_symbol,timeframe,price_basis,source_timezone,volume_type,calendar_id,origin,rights_state,rights_evidence_ref)
SELECT 'synthetic-'||p,'synthetic-source-'||p,s,s,t,'bid','UTC','tick','synthetic-calendar','native','approved','SYNTHETIC BENCHMARK ONLY'
FROM unnest(ARRAY['a','b']) p CROSS JOIN unnest(ARRAY['XAUUSD','EURUSD','GBPUSD','USDJPY','BTCUSD','ETHUSD','US30','NAS100','XAGUSD']) s CROSS JOIN unnest(ARRAY['M1','M5','M15','M30','H1','H4','D1']) t;
CREATE TABLE fixture_slots AS
WITH expanded AS (
 SELECT id,CASE timeframe WHEN 'M1' THEN 1 WHEN 'M5' THEN 5 WHEN 'M15' THEN 15 WHEN 'M30' THEN 30 WHEN 'H1' THEN 60 WHEN 'H4' THEN 240 ELSE 1440 END width,
 CASE timeframe WHEN 'M1' THEN 16 WHEN 'M5' THEN 8 WHEN 'M15' THEN 4 WHEN 'M30' THEN 2 WHEN 'H1' THEN 2 ELSE 1 END weight
 FROM psp_history_v2.series WHERE collection_provider LIKE 'synthetic-%'
)
SELECT row_number() OVER(ORDER BY id,k)-1 AS slot,id,width,weight,k-1 AS offset_in_series FROM expanded CROSS JOIN LATERAL generate_series(1,weight) k;
CREATE UNIQUE INDEX ON fixture_slots(slot);
SELECT count(*) AS synthetic_series FROM psp_history_v2.series WHERE collection_provider LIKE 'synthetic-%';
SQL
previous=0
for target in 10000 100000 500000 1000000 5000000 10000000; do
  echo "SYNTHETIC_MULTI_TARGET=$target"
  START=$(date +%s%N)
  pids=()
  for worker in 0 1 2 3; do
    lo=$((previous+(target-previous)*worker/4))
    hi=$((previous+(target-previous)*(worker+1)/4-1))
    psql -X -v ON_ERROR_STOP=1 -v lo="$lo" -v hi="$hi" > "/tmp/history-multi-$worker.log" <<'SQL' &
\timing on
WITH slots AS (SELECT count(*)::bigint AS n FROM fixture_slots)
INSERT INTO psp_history_v2.candles(series_id,open_time,end_time,open_price,high_price,low_price,close_price,volume,is_closed,is_incomplete,source_revision,collected_at)
SELECT s.id,'2020-01-01 UTC'::timestamptz+((i/n)*s.weight+s.offset_in_series)*s.width*interval '1 minute',
 '2020-01-01 UTC'::timestamptz+((i/n)*s.weight+s.offset_in_series+1)*s.width*interval '1 minute',
 100+s.id+i%100/100.0,102+s.id+i%100/100.0,99+s.id+i%100/100.0,101+s.id+i%100/100.0,2+i%50,true,false,'SYNTHETIC','2200-01-01 UTC'
FROM generate_series(:lo::bigint,:hi::bigint) i CROSS JOIN slots JOIN fixture_slots s ON s.slot=i%slots.n;
SQL
    pids+=("$!")
  done
  for pid in "${pids[@]}"; do wait "$pid"; done
  cat /tmp/history-multi-*.log
  echo "SYNTHETIC_CONCURRENT_IMPORT_MS=$(( ($(date +%s%N)-START)/1000000 ))"
  psql -X -v ON_ERROR_STOP=1 <<'SQL'
\timing on
ANALYZE psp_history_v2.candles;
SELECT 'SYNTHETIC_MULTI_STORAGE' AS metric,count(*) AS total_rows,pg_relation_size('psp_history_v2.candles') AS table_bytes,pg_indexes_size('psp_history_v2.candles') AS index_bytes,pg_total_relation_size('psp_history_v2.candles') AS total_bytes FROM psp_history_v2.candles;
SELECT count(*) AS series_count,min(n) AS smallest_series,max(n) AS largest_series FROM (SELECT series_id,count(*) n FROM psp_history_v2.candles WHERE series_id>3 GROUP BY series_id) q;
SELECT min(id) AS sid FROM psp_history_v2.series WHERE collection_provider LIKE 'synthetic-%' AND timeframe='M1' \gset
SELECT max(open_time) AS boundary FROM psp_history_v2.candles WHERE series_id=:sid \gset
EXPLAIN (ANALYZE,BUFFERS) SELECT open_time,open_price,high_price,low_price,close_price FROM psp_history_v2.candles WHERE series_id=:sid AND open_time<:'boundary' ORDER BY open_time DESC LIMIT 1000;
EXPLAIN (ANALYZE,BUFFERS) SELECT min(low_price),max(high_price),count(*) FROM psp_history_v2.candles WHERE series_id=:sid AND open_time>='2020-01-01 UTC' AND open_time<'2020-01-02 UTC';
INSERT INTO psp_history_v2.candles SELECT * FROM psp_history_v2.candles WHERE series_id=:sid ORDER BY open_time LIMIT 1000 ON CONFLICT DO NOTHING;
SELECT 'SYNTHETIC_INDEX_INTEGRITY' AS metric,indexrelid::regclass AS index_name,indisvalid,indisready FROM pg_index WHERE indrelid='psp_history_v2.candles'::regclass;
SELECT 'SYNTHETIC_BYTES_PER_ROW' AS metric,round(pg_total_relation_size('psp_history_v2.candles')::numeric/count(*),2) FROM psp_history_v2.candles;
SHOW shared_buffers;
SHOW work_mem;
SQL
  actual=$(psql -X -Atc 'SELECT count(*) FROM psp_history_v2.candles')
  [[ "$actual" == "$((target+2))" ]] || exit 1
  START=$(date +%s%N)
  pids=()
  for i in 0 1 2 3; do
    psql -X -v ON_ERROR_STOP=1 -Atc "SELECT count(*) FROM (SELECT open_time FROM psp_history_v2.candles WHERE series_id=(SELECT id FROM psp_history_v2.series WHERE collection_provider LIKE 'synthetic-%' AND timeframe='M1' ORDER BY id OFFSET $i LIMIT 1) ORDER BY open_time DESC LIMIT 1000) p" > "/tmp/history-multi-read-$i.txt" &
    pids+=("$!")
  done
  for pid in "${pids[@]}"; do wait "$pid"; done
  for i in 0 1 2 3; do
    expected=$(psql -X -Atc "SELECT least(1000,count(*)) FROM psp_history_v2.candles WHERE series_id=(SELECT id FROM psp_history_v2.series WHERE collection_provider LIKE 'synthetic-%' AND timeframe='M1' ORDER BY id OFFSET $i LIMIT 1)")
    [[ "$expected" -gt 0 && "$(cat "/tmp/history-multi-read-$i.txt")" == "$expected" ]] || exit 1
  done
  echo "SYNTHETIC_MULTI_CONCURRENT_READ_MS=$(( ($(date +%s%N)-START)/1000000 ))"
  docker stats --no-stream --format 'SYNTHETIC_DATABASE_CONTAINER_MEMORY={{.MemUsage}}' "$PG_CONTAINER"
  previous=$target
done
START=$(date +%s%N)
docker exec "$PG_CONTAINER" pg_dump -U postgres -d history_fixture --schema=psp_history_v2 --no-owner --no-privileges --format=custom > /tmp/history-multi.dump
echo "SYNTHETIC_MULTI_BACKUP_BYTES=$(stat -c %s /tmp/history-multi.dump) DUMP_MS=$(( ($(date +%s%N)-START)/1000000 ))"
docker exec "$PG_CONTAINER" createdb -U postgres history_fixture_restore
START=$(date +%s%N)
docker exec -i "$PG_CONTAINER" pg_restore -U postgres --exit-on-error --no-owner --no-privileges --dbname=history_fixture_restore < /tmp/history-multi.dump
restored=$(psql -X -d history_fixture_restore -Atc 'SELECT count(*) FROM psp_history_v2.candles')
[[ "$restored" == "10000002" ]] || exit 1
echo "SYNTHETIC_MULTI_RESTORE_ROWS=$restored RESTORE_MS=$(( ($(date +%s%N)-START)/1000000 ))"
rm -f /tmp/history-multi.dump /tmp/history-multi-*.log /tmp/history-multi-read-*.txt
echo 'SYNTHETIC_MULTI_CAPACITY_PASS'
