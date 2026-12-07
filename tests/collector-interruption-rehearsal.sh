#!/usr/bin/env bash
set -euo pipefail
[[ "${PGHOST:-}" == "127.0.0.1" && "${PGDATABASE:-}" == "history_fixture" ]] || exit 1
psql -X -v ON_ERROR_STOP=1 -f tests/collector-interruption-rehearsal.sql
# New connections after simulated failure/restart.
psql -X -v ON_ERROR_STOP=1 <<'SQL'
SELECT psp_gold_archive.collect_tick();
SELECT psp_market_archive.collect_tick();
SELECT fixture.assert((SELECT count(*) FROM psp_gold_archive.candles)=3 AND (SELECT count(*) FROM psp_market_archive.candles)=3,'restart did not recover');
SELECT fixture.assert((SELECT pending_id FROM psp_gold_archive.collection_state) IS NULL AND (SELECT pending_id FROM psp_market_archive.series) IS NULL,'restart pending state incorrect');
SQL
# Distinct real database sessions exercise the shared advisory lock.
psql -X -v ON_ERROR_STOP=1 -c "BEGIN; SELECT pg_advisory_xact_lock(77120261207::bigint); SELECT pg_sleep(5); COMMIT;" >/tmp/collector-fixture-lock.log &
lockpid=$!
for i in $(seq 1 30); do
  if [[ "$(psql -X -Atc "select count(*) from pg_locks where locktype='advisory' and granted")" != "0" ]]; then break; fi
  sleep .1
done
psql -X -v ON_ERROR_STOP=1 -c "SELECT fixture.assert(psp_gold_archive.collect_tick()->>'status'='busy' AND psp_market_archive.collect_tick()->>'status'='busy','overlap not rejected');"
wait "$lockpid"
# Exercise actual row-cap condition without allocating another 6.3 million candle rows.
# Transaction-local replacement by a count-only synthetic view; roll back before reuse.
psql -X -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
ALTER TABLE psp_market_archive.candles RENAME TO fixture_saved_candles;
CREATE VIEW psp_market_archive.candles AS SELECT i FROM generate_series(1,6300000) i;
UPDATE psp_gold_archive.collection_state SET requested_at=NULL,pending_id=NULL;
UPDATE psp_market_archive.series SET requested_at=NULL,pending_id=NULL;
DO $$DECLARE before_count bigint;BEGIN
 SELECT count(*) INTO before_count FROM net.fixture_requests;
 PERFORM fixture.assert((psp_gold_archive.collect_tick()->>'storage_cap')::boolean,'gold cap failed');
 PERFORM fixture.assert((psp_market_archive.collect_tick()->>'storage_cap')::boolean,'market cap failed');
 PERFORM fixture.assert(psp_market_archive.ingest_response(999,'EURUSD','1m')->>'status'='storage-cap','ingest cap failed');
 PERFORM fixture.assert((SELECT count(*) FROM net.fixture_requests)=before_count,'provider queued at cap');
END$$;
ROLLBACK;
SELECT fixture.assert((SELECT count(*) FROM psp_market_archive.candles)=3,'rollback lost fixture data');
SELECT 'COLLECTOR_RESTART_CONCURRENCY_ROW_CAP_PASS';
SQL
