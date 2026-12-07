#!/usr/bin/env bash
set -euo pipefail
# Only an ephemeral loopback PostgreSQL service with the fixture DB is supported.
[[ "${PGHOST:-}" == "127.0.0.1" && "${PGDATABASE:-}" == "history_fixture" && "${PGUSER:-}" == "postgres" ]] || { echo 'Refusing non-fixture connection'; exit 1; }
psql -X -v ON_ERROR_STOP=1 -f tests/history-shadow-schema.sql
for target in 100000 500000 1000000; do
  echo "SYNTHETIC_BENCHMARK_TARGET=${target}"
  psql -X -v ON_ERROR_STOP=1 -v target="$target" <<'SQL'
\timing on
SELECT coalesce(max(extract(epoch from (open_time-'2024-01-01 UTC'::timestamptz))/60),0)::bigint AS previous FROM psp_history_v2.candles WHERE series_id=1 \gset
INSERT INTO psp_history_v2.candles(series_id,open_time,end_time,open_price,high_price,low_price,close_price,volume,is_closed,is_incomplete,source_revision,collected_at)
SELECT 1,'2024-01-01 UTC'::timestamptz+n*interval '1 minute','2024-01-01 UTC'::timestamptz+(n+1)*interval '1 minute',100+n%100,102+n%100,99+n%100,101+n%100,2,true,false,'SYNTHETIC','2027-01-01 UTC'
FROM generate_series(:previous+1,:target-1) n;
ANALYZE psp_history_v2.candles;
SELECT 'SYNTHETIC_STORAGE' AS metric,count(*) AS series_rows,pg_relation_size('psp_history_v2.candles') AS table_bytes,pg_indexes_size('psp_history_v2.candles') AS index_bytes,pg_total_relation_size('psp_history_v2.candles') AS total_bytes FROM psp_history_v2.candles WHERE series_id=1;
SELECT CASE WHEN count(*)=:target THEN 'COUNT_PASS' ELSE 'COUNT_FAIL' END AS count_result FROM psp_history_v2.candles WHERE series_id=1;
EXPLAIN (ANALYZE,BUFFERS) SELECT open_time,open_price,high_price,low_price,close_price FROM psp_history_v2.candles WHERE series_id=1 AND open_time<'2024-01-01 UTC'::timestamptz+(:target/2)*interval '1 minute' ORDER BY open_time DESC LIMIT 1000;
EXPLAIN (ANALYZE,BUFFERS) SELECT min(low_price),max(high_price),count(*) FROM psp_history_v2.candles WHERE series_id=1 AND open_time>='2024-01-01 UTC'::timestamptz AND open_time<'2024-01-02 UTC'::timestamptz;
INSERT INTO psp_history_v2.candles SELECT * FROM psp_history_v2.candles WHERE series_id=1 ORDER BY open_time LIMIT 1000 ON CONFLICT DO NOTHING;
SQL
  actual=$(psql -X -Atc 'SELECT count(*) FROM psp_history_v2.candles WHERE series_id=1')
  [[ "$actual" == "$target" ]] || exit 1
  START=$(date +%s%N)
  pids=()
  for i in 1 2 3 4; do
    psql -X -v ON_ERROR_STOP=1 -Atc "SELECT count(*) FROM (SELECT open_time FROM psp_history_v2.candles WHERE series_id=1 AND open_time<'2024-01-01 UTC'::timestamptz+($target-$i)*interval '1 minute' ORDER BY open_time DESC LIMIT 1000) p" > "/tmp/history-read-$i.txt" &
    pids+=("$!")
  done
  for pid in "${pids[@]}"; do wait "$pid"; done
  for i in 1 2 3 4; do [[ "$(cat "/tmp/history-read-$i.txt")" == "1000" ]] || exit 1; done
  echo "SYNTHETIC_CONCURRENT_4_READS_MS=$(( ($(date +%s%N)-START)/1000000 ))"
done
START=$(date +%s%N)
[[ -n "${PG_CONTAINER:-}" && "$(docker inspect --format '{{.Config.Image}}' "$PG_CONTAINER")" == 'postgres:17.6' ]] || { echo 'Refusing non-fixture backup target'; exit 1; }
docker exec "$PG_CONTAINER" pg_dump -U postgres -d history_fixture --schema=psp_history_v2 --no-owner --no-privileges --format=custom > /tmp/history-fixture.dump
echo "SYNTHETIC_BACKUP_BYTES=$(stat -c %s /tmp/history-fixture.dump) DUMP_MS=$(( ($(date +%s%N)-START)/1000000 ))"
docker exec "$PG_CONTAINER" createdb -U postgres history_fixture_restore
START=$(date +%s%N)
docker exec -i "$PG_CONTAINER" pg_restore -U postgres --exit-on-error --no-owner --no-privileges --dbname=history_fixture_restore < /tmp/history-fixture.dump
restored=$(psql -X -d history_fixture_restore -Atc 'SELECT count(*) FROM psp_history_v2.candles')
[[ "$restored" == "1000001" ]] || exit 1
echo "SYNTHETIC_RESTORE_ROWS=$restored RESTORE_MS=$(( ($(date +%s%N)-START)/1000000 ))"
rm -f /tmp/history-fixture.dump /tmp/history-read-*.txt
echo 'SYNTHETIC_BENCHMARK_PASS'
